import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export const SECRET = "clave-de-prueba-larga";

export type Received = { headers: IncomingHttpHeaders; body: string };

/** Un destino HTTP de verdad en esta computadora. `reply` decide qué contesta; sin él, 204. */
export async function receiver(t: TestContext, reply?: (response: ServerResponse, count: number) => void) {
  const requests: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ headers: request.headers, body: Buffer.concat(chunks).toString() });
      if (reply) reply(response, requests.length);
      else response.writeHead(204).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, requests };
}

export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("se agotó la espera");
    await new Promise((done) => setTimeout(done, 20));
  }
}

export function createDestination(panelUrl: string, fields: Record<string, string>): Promise<Response> {
  return fetch(`${panelUrl}/destinos`, {
    method: "POST",
    headers: { origin: panelUrl },
    body: new URLSearchParams({ name: "tienda", scheme: "github", secret: SECRET, ...fields }),
    redirect: "manual",
  });
}

export function sendGithub(inUrl: string, delivery: string, body = '{"ok":true}', secret = SECRET): Promise<Response> {
  return fetch(`${inUrl}/in/tienda`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-delivery": delivery,
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  });
}
