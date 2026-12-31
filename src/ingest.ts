import type { IncomingHttpHeaders } from "node:http";
import { handle, HttpError, readBody, send } from "./http-util.ts";
import { verify } from "./signatures.ts";
import type { Store } from "./store.ts";

export const MAX_BODY_BYTES = 1024 * 1024;

const FORWARDED = /^(content-type|user-agent|x-github-.+|x-hub-.+|stripe-signature|webhook-.+)$/;

/** Las cabeceras que describen el aviso. Cookies, credenciales y las de la conexión no se guardan. */
export function forwardedHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter((entry): entry is [string, string] => FORWARDED.test(entry[0]) && typeof entry[1] === "string"),
  );
}

/** La puerta de entrada: POST /in/<destino>. Comprueba, guarda y contesta; la entrega va aparte. */
export function ingestHandler(store: Store, onAccepted: () => void) {
  return handle(async (request, response) => {
    const name = /^\/in\/([a-z0-9-]+)$/.exec(request.url?.split("?")[0] ?? "")?.[1];
    const destination = name ? store.destinationByName(name) : undefined;
    if (!destination) throw new HttpError(404, "No existe ese destino.");
    if (request.method !== "POST") throw new HttpError(405, "Solo POST.");

    const body = await readBody(request, MAX_BODY_BYTES);
    const result = verify(destination.scheme, destination.secret, request.headers, body);
    if (!result.ok) {
      console.warn(`${new Date().toISOString()} aviso rechazado en /in/${destination.name}: ${result.reason}`);
      throw new HttpError(401, result.reason);
    }
    if (!store.addEvent(destination.id, result.key, forwardedHeaders(request.headers), body)) {
      return send(response, 200, "duplicado, ya lo tenía");
    }
    send(response, 202, "recibido");
    onAccepted();
  });
}
