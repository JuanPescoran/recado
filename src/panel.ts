import type { IncomingMessage, ServerResponse } from "node:http";
import { handle, HttpError, readBody, send } from "./http-util.ts";
import { urlProblem } from "./net-guard.ts";
import { isScheme, secretProblem } from "./signatures.ts";
import { STATUSES, type Store } from "./store.ts";
import { destinationsPage, eventPage, eventsPage, STYLES } from "./views.ts";

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "referrer-policy": "same-origin",
};

/** Frena páginas ajenas: un Host que no es local (DNS rebinding) y formularios enviados desde otro sitio (CSRF). */
function checkOrigin(request: IncomingMessage): void {
  const host = request.headers.host ?? "";
  const port = request.socket.localPort;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, "Host no permitido.");
  if (request.method === "GET") return;
  const site = request.headers["sec-fetch-site"];
  const sameOrigin = site ? site === "same-origin" : request.headers.origin === `http://${host}`;
  if (!sameOrigin) throw new HttpError(403, "Origen no permitido.");
}

function html(response: ServerResponse, status: number, body: string): void {
  send(response, status, body, "text/html; charset=utf-8");
}

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(303, { location });
  response.end();
}

export function panelHandler(store: Store, inUrl: () => string, onRetry: () => void) {
  async function createDestination(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = new URLSearchParams((await readBody(request, 16 * 1024)).toString("utf8"));
    const [name, url, scheme, secret] = ["name", "url", "scheme", "secret"].map((field) => (form.get(field) ?? "").trim()) as [
      string, string, string, string,
    ];
    const reject = (error: string) =>
      html(response, 400, destinationsPage(store.destinations(), inUrl(), error, { name, url, scheme }));

    if (!/^[a-z0-9-]{1,40}$/.test(name)) return reject("El nombre solo admite minúsculas, números y guiones (hasta 40).");
    if (!isScheme(scheme)) return reject("Elige un tipo de firma.");
    const problem = urlProblem(url) ?? secretProblem(scheme, secret);
    if (problem) return reject(problem);
    if (!store.createDestination({ name, url, scheme, secret })) return reject("Ya existe un destino con ese nombre.");
    redirect(response, "/destinos");
  }

  return handle(async (request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    checkOrigin(request);
    const url = new URL(`http://panel${request.url}`);
    const route = `${request.method} ${url.pathname}`;

    if (route === "GET /") {
      const filter = STATUSES.find((status) => status === url.searchParams.get("estado"));
      const before = Number(url.searchParams.get("antes")) || undefined;
      return html(response, 200, eventsPage(store.events(filter, before), store.counts(), filter));
    }
    if (route === "GET /estilo.css") return send(response, 200, STYLES, "text/css; charset=utf-8");
    if (route === "GET /destinos") return html(response, 200, destinationsPage(store.destinations(), inUrl()));
    if (route === "POST /destinos") return createDestination(request, response);

    const detail = /^GET \/avisos\/(\d{1,15})$/.exec(route);
    const event = detail && store.event(Number(detail[1]));
    if (event) return html(response, 200, eventPage(event));

    const retry = /^POST \/avisos\/(\d{1,15})\/reintentar$/.exec(route);
    if (retry && store.retry(Number(retry[1]))) {
      onRetry();
      return redirect(response, "/");
    }
    throw new HttpError(404, "No encontrado.");
  });
}
