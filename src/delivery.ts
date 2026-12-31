import http from "node:http";
import https from "node:https";
import { guardedLookup, urlProblem } from "./net-guard.ts";
import { nextDelayMs } from "./retry.ts";
import { resign } from "./signatures.ts";
import type { Store } from "./store.ts";

const PER_DESTINATION = 4;
const TOTAL = 16;

/** Hace un POST y devuelve null si el destino contestó 2xx, o el motivo del fallo. No sigue redirecciones. */
export function post(url: string, headers: Record<string, string>, body: Buffer, timeoutMs: number): Promise<string | null> {
  const problem = urlProblem(url);
  if (problem) return Promise.resolve(problem);
  return new Promise((done) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const failed = (error: NodeJS.ErrnoException) =>
      done(signal.aborted ? `sin respuesta en ${timeoutMs / 1000} s` : error.code ?? error.message);
    try {
      const client = new URL(url).protocol === "https:" ? https : http;
      const options = {
        method: "POST",
        headers: { ...headers, "content-length": String(body.length) },
        lookup: guardedLookup,
        agent: false,
        signal,
      };
      const request = client.request(url, options, (response) => {
        const status = response.statusCode ?? 0;
        done(status >= 200 && status < 300 ? null : `respondió ${status}`);
        response.on("error", () => {});
        response.destroy();
      });
      request.on("error", failed);
      // Un 101 no llega como respuesta: sin esto la promesa no terminaría nunca.
      request.on("upgrade", (_response, socket) => {
        socket.destroy();
        done("respondió 101");
      });
      request.on("close", () => failed(new Error("conexión cerrada sin respuesta")));
      request.end(body);
    } catch (error) {
      failed(error as Error);
    }
  });
}

export type DispatcherOptions = { schedule: number[]; timeoutMs: number; pollMs?: number };

/**
 * Entrega lo que está pendiente. Lo que va en camino solo se recuerda en memoria: si el proceso muere,
 * el aviso sigue "pending" en la base y sale otra vez al arrancar.
 */
export class Dispatcher {
  #store: Store;
  #options: DispatcherOptions;
  #inFlight = new Map<number, { destinationId: number; done: Promise<void> }>();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(store: Store, options: DispatcherOptions) {
    this.#store = store;
    this.#options = options;
  }

  start(): void {
    this.#timer = setInterval(() => this.tick(), this.#options.pollMs ?? 250);
    this.tick();
  }

  /** Deja de tomar avisos y espera a los que ya salieron. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#timer);
    await Promise.all([...this.#inFlight.values()].map((delivery) => delivery.done));
  }

  tick(): void {
    if (this.#stopped) return;
    for (const { id, destinationId } of this.#store.due(Date.now(), PER_DESTINATION)) {
      const running = [...this.#inFlight.values()];
      if (running.length >= TOTAL) return;
      if (this.#inFlight.has(id)) continue;
      if (running.filter((delivery) => delivery.destinationId === destinationId).length >= PER_DESTINATION) continue;
      const done = this.#deliver(id, destinationId)
        .catch((error: unknown) => console.error(`No se pudo procesar el aviso ${id}:`, error))
        .finally(() => this.#inFlight.delete(id));
      this.#inFlight.set(id, { destinationId, done });
    }
  }

  async #deliver(id: number, destinationId: number): Promise<void> {
    const event = this.#store.event(id);
    const destination = this.#store.destinationById(destinationId);
    if (!event || !destination) return;
    const headers = {
      ...event.headers,
      ...resign(destination.scheme, destination.secret, event.key, event.body),
      "recado-event-id": String(id),
    };
    const error = await post(destination.url, headers, event.body, this.#options.timeoutMs);
    if (error === null) return this.#store.markDelivered(id);
    const delay = nextDelayMs(this.#options.schedule, event.attempts + 1);
    this.#store.markFailed(id, error, delay === null ? null : Date.now() + delay, event.nextAttemptAt);
  }
}
