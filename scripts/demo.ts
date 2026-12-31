/*
 * Recado con datos de ejemplo: tres destinos (uno sano, uno que falla al principio y uno caído),
 * avisos firmados, un duplicado y una firma falsa. Usa una base temporal y no toca tus datos.
 */
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

const SECRET = "clave-solo-para-la-demo";
const directory = mkdtempSync(join(tmpdir(), "recado-demo-"));
const config = loadConfig();
const app = await startApp({ ...config, databasePath: join(directory, "demo.db"), schedule: [2, 4, 8] });

let flakyCalls = 0;
const receiver = createServer((request, response) => {
  request.resume();
  const status = request.url === "/caido" ? 503 : request.url === "/inestable" && ++flakyCalls <= 2 ? 500 : 200;
  response.writeHead(status).end();
});
await new Promise<void>((done) => receiver.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

for (const [name, path] of [["tienda", "/sano"], ["inventario", "/inestable"], ["contabilidad", "/caido"]]) {
  await fetch(`${app.panelUrl}/destinos`, {
    method: "POST",
    headers: { origin: app.panelUrl },
    body: new URLSearchParams({ name: name!, url: base + path, scheme: "github", secret: SECRET }),
    redirect: "manual",
  });
}

async function notify(destination: string, delivery: string, secret = SECRET): Promise<void> {
  const body = JSON.stringify({ pedido: delivery, total: "149.90" });
  const response = await fetch(`${app.inUrl}/in/${destination}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-delivery": delivery,
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  });
  console.log(`  ${destination.padEnd(13)} ${delivery.padEnd(10)} -> ${response.status} ${await response.text()}`);
}

console.log("Enviando avisos de ejemplo:");
await notify("tienda", "pedido-1");
await notify("tienda", "pedido-2");
await notify("tienda", "pedido-1");
await notify("tienda", "pedido-3", "una-clave-que-no-es");
await notify("inventario", "pedido-4");
await notify("contabilidad", "pedido-5");
console.log(`\nAbre ${app.panelUrl}\nEn unos 15 segundos «contabilidad» pasa a «Falló». Ctrl+C para salir.`);

process.once("SIGINT", async () => {
  receiver.close();
  await app.stop();
  rmSync(directory, { recursive: true, force: true });
  process.exit(0);
});
