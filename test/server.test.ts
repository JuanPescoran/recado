import assert from "node:assert/strict";
import { request } from "node:http";
import { connect } from "node:net";
import { test, type TestContext } from "node:test";
import { Webhook } from "standardwebhooks";
import { startApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { MAX_BODY_BYTES } from "../src/ingest.ts";
import { createDestination, receiver, SECRET, sendGithub, waitFor } from "./helpers.ts";

async function start(t: TestContext) {
  const app = await startApp({ ...loadConfig({}), databasePath: ":memory:", inPort: 0, panelPort: 0, schedule: [] });
  t.after(() => app.stop());
  return app;
}

const page = async (url: string) => (await fetch(url)).text();

test("recibe, rechaza lo mal firmado y no duplica", async (t) => {
  const app = await start(t);
  const target = await receiver(t);
  assert.equal((await createDestination(app.panelUrl, { url: target.url })).status, 303);

  assert.equal((await sendGithub(app.inUrl, "d1")).status, 202);
  assert.equal((await sendGithub(app.inUrl, "d1")).status, 200);
  assert.equal((await sendGithub(app.inUrl, "d2", "{}", "otra-clave-equivocada")).status, 401);
  assert.equal((await sendGithub(app.inUrl, "d3", "a".repeat(MAX_BODY_BYTES + 1))).status, 413);
  assert.equal((await fetch(`${app.inUrl}/in/nadie`, { method: "POST" })).status, 404);
  assert.equal((await fetch(`${app.inUrl}/in/tienda`)).status, 405);

  await waitFor(async () => (await page(`${app.panelUrl}/?estado=delivered`)).includes("#1"));
  assert.equal(target.requests.length, 1);
});

test("el panel no está en el puerto de avisos", async (t) => {
  const app = await start(t);
  assert.equal((await fetch(`${app.inUrl}/`)).status, 404);
  assert.equal((await fetch(`${app.inUrl}/destinos`)).status, 404);
});

test("rechaza formularios de otro sitio y un Host ajeno", async (t) => {
  const app = await start(t);
  const form = new URLSearchParams({ name: "malo", url: "http://example.com", scheme: "github", secret: SECRET });
  const attempts: Record<string, string>[] = [{}, { origin: "http://malo.example" }, { origin: "null" },
    { "sec-fetch-site": "cross-site", origin: app.panelUrl }];
  for (const headers of attempts) {
    const response = await fetch(`${app.panelUrl}/destinos`, { method: "POST", headers, body: form });
    assert.equal(response.status, 403, JSON.stringify(headers));
  }
  const rebinding = await new Promise<number>((done) =>
    request(app.panelUrl, { headers: { host: "malo.example" } }, (response) => done(response.resume().statusCode!)).end(),
  );
  assert.equal(rebinding, 403);
  assert.doesNotMatch(await page(`${app.panelUrl}/destinos`), />malo</);
});

test("valida el destino, escapa el HTML y nunca muestra la clave", async (t) => {
  const app = await start(t);
  const invalid: Record<string, string>[] = [{ name: "Con Espacios" }, { scheme: "md5" }, { url: "ftp://x" }, { secret: "corta" }];
  for (const fields of invalid) {
    const response = await createDestination(app.panelUrl, { url: "http://127.0.0.1:1/", ...fields });
    assert.equal(response.status, 400, JSON.stringify(fields));
  }
  await createDestination(app.panelUrl, { url: "http://127.0.0.1:1/<script>" });
  assert.equal((await createDestination(app.panelUrl, { url: "http://127.0.0.1:1/" })).status, 400);
  const destinations = await page(`${app.panelUrl}/destinos`);
  assert.doesNotMatch(destinations, /<script>/);
  assert.doesNotMatch(destinations, new RegExp(SECRET));

  await sendGithub(app.inUrl, "d1", "<img src=x onerror=alert(1)>");
  const detail = await fetch(`${app.panelUrl}/avisos/1`);
  assert.match(detail.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.match(await detail.text(), /&lt;img src=x/);
});

test("rutas que no existen dan 404", async (t) => {
  const app = await start(t);
  assert.equal((await fetch(`${app.panelUrl}/avisos/99`)).status, 404);
  const retry = await fetch(`${app.panelUrl}/avisos/99/reintentar`, { method: "POST", headers: { origin: app.panelUrl } });
  assert.equal(retry.status, 404);
  assert.equal((await fetch(`${app.panelUrl}/estilo.css`)).status, 200);
});

test("la configuración rechaza valores sin sentido", () => {
  assert.throws(() => loadConfig({ RECADO_IN_PORT: "abc" }), /RECADO_IN_PORT/);
  assert.throws(() => loadConfig({ RECADO_RETRY_SECONDS: "1,,2" }), /RECADO_RETRY_SECONDS/);
  assert.deepEqual(loadConfig({ RECADO_RETRY_SECONDS: "1,2" }).schedule, [1, 2]);
});

test("apaga aunque quede una conexión abierta que no manda nada", { timeout: 5000 }, async () => {
  const app = await startApp({ ...loadConfig({}), databasePath: ":memory:", inPort: 0, panelPort: 0 });
  const socket = connect(Number(new URL(app.inUrl).port), "127.0.0.1").on("error", () => {});
  await new Promise((done) => socket.once("connect", done));
  const fallback = setTimeout(() => socket.destroy(), 6000);
  await app.stop();
  clearTimeout(fallback);
  socket.destroy();
});

test("Reintentar desde el panel vuelve a entregar un aviso fallido", async (t) => {
  const app = await start(t);
  const target = await receiver(t, (response, count) => response.writeHead(count === 1 ? 500 : 200).end());
  await createDestination(app.panelUrl, { url: target.url });
  await sendGithub(app.inUrl, "d1");
  await waitFor(async () => (await page(`${app.panelUrl}/?estado=dead`)).includes("#1"));

  const retry = await fetch(`${app.panelUrl}/avisos/1/reintentar`, {
    method: "POST",
    headers: { origin: app.panelUrl },
    redirect: "manual",
  });
  assert.equal(retry.status, 303);
  await waitFor(async () => (await page(`${app.panelUrl}/?estado=delivered`)).includes("#1"));
  assert.equal(target.requests.length, 2);
});

test("un aviso Standard Webhooks llega al destino verificable, íntegro y sin credenciales", async (t) => {
  const app = await start(t);
  const target = await receiver(t);
  const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
  await createDestination(app.panelUrl, { url: target.url, scheme: "standard", secret });

  const oracle = new Webhook(secret);
  const body = '{"nota":"ñandú",  "monto":"10.50"}';
  const now = new Date();
  const response = await fetch(`${app.inUrl}/in/tienda`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": "msg_1",
      "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
      "webhook-signature": oracle.sign("msg_1", now, body),
      authorization: "Bearer privado",
      cookie: "sesion=privada",
    },
    body,
  });
  assert.equal(response.status, 202);
  await waitFor(() => target.requests.length === 1);
  const received = target.requests[0]!;
  assert.equal(received.body, body);
  assert.equal(received.headers["content-type"], "application/json");
  assert.equal(received.headers.authorization, undefined);
  assert.equal(received.headers.cookie, undefined);
  assert.doesNotThrow(() => oracle.verify(received.body, received.headers as Record<string, string>));
});

test("una ruta rara del panel da 404 y un puerto con decimales se rechaza", async (t) => {
  const app = await start(t);
  assert.equal((await fetch(`${app.panelUrl}//`)).status, 404);
  assert.throws(() => loadConfig({ RECADO_IN_PORT: "80.5" }), /RECADO_IN_PORT/);
});

test("con más de 100 avisos, los antiguos siguen a un clic", async (t) => {
  const app = await start(t);
  await createDestination(app.panelUrl, { url: "http://127.0.0.1:1/" });
  for (let n = 1; n <= 101; n++) await sendGithub(app.inUrl, `d${n}`);
  const first = await page(app.panelUrl);
  assert.doesNotMatch(first, />#1</);
  const older = /href="([^"]*antes=\d+)"/.exec(first)![1]!.replaceAll("&amp;", "&");
  assert.match(await page(app.panelUrl + older), />#1</);
});
