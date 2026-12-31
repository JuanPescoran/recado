/*
 * Mide dos cosas contra las metas del README: cuánto tarda en contestar un aviso, también con la cola llena,
 * y cuánto tarda en vaciar una cola. Sale con 1 si alguna meta no se cumple.
 */
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/store.ts";

const SECRET = "clave-solo-para-medir";
const body = JSON.stringify({ datos: "x".repeat(1000) });
const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

const GOALS = { answerMs: 300, drainSeconds: 5 };
const QUEUE = 20_000;
const DRAIN = 1000;
const directory = mkdtempSync(join(tmpdir(), "recado-bench-"));

/** Una base en disco, como en el uso real, con `pending` avisos ya esperando a `url`. */
function prepare(name: string, url: string, pending: number): string {
  const path = join(directory, `${name}.db`);
  const store = new Store(path);
  store.createDestination({ name: "medida", url, scheme: "github", secret: SECRET });
  for (let n = 0; n < pending; n++) store.addEvent(1, `previo-${n}`, {}, Buffer.from(body));
  store.close();
  return path;
}

const start = (databasePath: string) =>
  startApp({ ...loadConfig({}), databasePath, inPort: 0, panelPort: 0, schedule: Array(10).fill(3600) });

/** Milisegundos que tarda en contestar 95 de cada 100 avisos, mandados de veinte en veinte. */
async function answerMs(pending: number): Promise<number> {
  const silent = createServer(() => {});
  await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
  // El destino recibe y no contesta: la cola se queda llena mientras se mide.
  const app = await start(prepare(`cola-${pending}`, `http://127.0.0.1:${(silent.address() as AddressInfo).port}/`, pending));
  const times: number[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 20 }, async () => {
      while (next < 2000) {
        const delivery = String(next++);
        const before = performance.now();
        const response = await fetch(`${app.inUrl}/in/medida`, {
          method: "POST",
          headers: { "x-github-delivery": delivery, "x-hub-signature-256": signature },
          body,
        });
        await response.arrayBuffer();
        if (response.status !== 202) throw new Error(`respondió ${response.status}`);
        times.push(performance.now() - before);
      }
    }),
  );
  silent.closeAllConnections();
  silent.close();
  await app.stop();
  return times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)]!;
}

/** Segundos en entregar lo que quedó esperando, desde que se prende. */
async function drainSeconds(): Promise<number> {
  let received = 0;
  let finish = () => {};
  const all = new Promise<void>((done) => (finish = done));
  const target = createServer((request, response) => {
    request.resume();
    response.writeHead(204).end();
    if (++received === DRAIN) finish();
  });
  await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
  const path = prepare("vaciar", `http://127.0.0.1:${(target.address() as AddressInfo).port}/`, DRAIN);
  const started = performance.now();
  const app = await start(path);
  await all;
  const seconds = (performance.now() - started) / 1000;
  await app.stop();
  target.close();
  return seconds;
}

const empty = await answerMs(0);
const full = await answerMs(QUEUE);
const drain = await drainSeconds();
rmSync(directory, { recursive: true, force: true });

console.log(`${cpus()[0]?.model.trim()}, Node ${process.versions.node}`);
const results = [
  { what: "Contestar, con la cola vacía (p95)", value: empty, goal: GOALS.answerMs, unit: "ms" },
  { what: `Contestar, con ${QUEUE} esperando (p95)`, value: full, goal: GOALS.answerMs, unit: "ms" },
  { what: `Entregar ${DRAIN} que esperaban`, value: drain, goal: GOALS.drainSeconds, unit: "s" },
];
for (const { what, value, goal, unit } of results) {
  console.log(`${value <= goal ? "cumple" : "NO CUMPLE"}  ${what}: ${value.toFixed(1)} ${unit} (meta: ${goal} ${unit})`);
}
process.exitCode = results.every(({ value, goal }) => value <= goal) ? 0 : 1;
