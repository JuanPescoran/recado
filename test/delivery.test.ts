import assert from "node:assert/strict";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type AddressInfo, type Socket } from "node:net";
import type { ServerResponse } from "node:http";
import { mock, test, type TestContext } from "node:test";
import { Dispatcher, post } from "../src/delivery.ts";
import { Store } from "../src/store.ts";
import { receiver, SECRET, waitFor } from "./helpers.ts";

function dispatch(t: TestContext, url: string, schedule: number[]) {
  const store = new Store(":memory:");
  store.createDestination({ name: "tienda", url, scheme: "stripe", secret: SECRET });
  const dispatcher = new Dispatcher(store, { schedule, timeoutMs: 300, pollMs: 10 });
  t.after(async () => {
    await dispatcher.stop();
    store.close();
  });
  return { store, dispatcher };
}

test("reintenta hasta que el destino contesta y vuelve a firmar", async (t) => {
  const target = await receiver(t, (response, count) => response.writeHead(count < 3 ? 500 : 200).end());
  const { store, dispatcher } = dispatch(t, target.url, [0.01, 0.01, 0.01]);
  store.addEvent(1, "evt_1", { "stripe-signature": "t=1,v1=vieja" }, Buffer.from('{"id":"evt_1"}'));
  dispatcher.start();
  await waitFor(() => store.counts().delivered === 1);
  assert.equal(store.event(1)!.attempts, 3);
  assert.equal(target.requests[2]!.headers["recado-event-id"], "1");
  assert.doesNotMatch(String(target.requests[2]!.headers["stripe-signature"]), /vieja/);
});

test("si nunca contesta, lo aparta con el motivo", async (t) => {
  const target = await receiver(t, () => {});
  const { store, dispatcher } = dispatch(t, target.url, [0.01]);
  store.addEvent(1, "evt_1", {}, Buffer.from("{}"));
  dispatcher.start();
  await waitFor(() => store.counts().dead === 1);
  assert.equal(store.event(1)!.lastError, "sin respuesta en 0.3 s");
  assert.equal(target.requests.length, 2);
});

test("no manda dos veces lo que ya va en camino", async (t) => {
  const target = await receiver(t, (response) => setTimeout(() => response.writeHead(200).end(), 100));
  const { store, dispatcher } = dispatch(t, target.url, []);
  for (let n = 0; n < 10; n++) store.addEvent(1, `k${n}`, {}, Buffer.from("x"));
  dispatcher.start();
  await waitFor(() => store.counts().delivered === 10);
  assert.equal(target.requests.length, 10);
});

test("una redirección, un puerto cerrado y una IP vedada son fallos", async (t) => {
  const elsewhere = await receiver(t);
  const redirecting = await receiver(t, (response) => response.writeHead(302, { location: elsewhere.url }).end());
  assert.equal(await post(redirecting.url, {}, Buffer.from("x"), 1000), "respondió 302");
  assert.equal(elsewhere.requests.length, 0);
  assert.equal(await post("http://127.0.0.1:1/", {}, Buffer.from("x"), 1000), "no se pudo conectar (ECONNREFUSED)");
  assert.match((await post("http://169.254.169.254/", {}, Buffer.from("x"), 1000))!, /no está permitida/);
  assert.match((await post(elsewhere.url, { "x-mala": "a\nb" }, Buffer.from("x"), 1000))!, /ERR_INVALID_CHAR/);
});

test("no sigue más de 4 entregas a la vez por destino, y uno colgado no frena a los demás", async (t) => {
  const hanging = await receiver(t, () => {});
  const healthy = await receiver(t);
  const { store, dispatcher } = dispatch(t, hanging.url, []);
  store.createDestination({ name: "otra", url: healthy.url, scheme: "github", secret: SECRET });
  for (let n = 0; n < 10; n++) store.addEvent(1, `k${n}`, {}, Buffer.from("x"));
  store.addEvent(2, "sana", {}, Buffer.from("x"));
  dispatcher.start();
  await waitFor(() => healthy.requests.length === 1 && hanging.requests.length === 4);
  // Varias vueltas del reloj (cada 10 ms), antes de que venza el tiempo límite de 300 ms.
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(hanging.requests.length, 4);
});

test("vacía la cola sin esperar al reloj: al terminar una entrega sale la siguiente", async (t) => {
  const target = await receiver(t);
  const store = new Store(":memory:");
  store.createDestination({ name: "tienda", url: target.url, scheme: "github", secret: SECRET });
  for (let n = 0; n < 200; n++) store.addEvent(1, `k${n}`, {}, Buffer.from("x"));
  // El reloj suena una vez por minuto: si la cola dependiera de él, solo saldrían las primeras cuatro.
  const dispatcher = new Dispatcher(store, { schedule: [], timeoutMs: 2000, pollMs: 60_000 });
  t.after(async () => {
    await dispatcher.stop();
    store.close();
  });
  dispatcher.start();
  await waitFor(() => store.counts().delivered === 200);
  assert.equal(target.requests.length, 200);
});

test("cinco destinos colgados no frenan a uno sano", async (t) => {
  const hanging = await receiver(t, () => {});
  const healthy = await receiver(t);
  const store = new Store(":memory:");
  for (let d = 1; d <= 5; d++) store.createDestination({ name: `cuelga-${d}`, url: hanging.url, scheme: "github", secret: SECRET });
  store.createDestination({ name: "sano", url: healthy.url, scheme: "github", secret: SECRET });
  for (let d = 1; d <= 5; d++) for (let n = 0; n < 6; n++) store.addEvent(d, `k${n}`, {}, Buffer.from("x"));
  store.addEvent(6, "sana", {}, Buffer.from("x"));
  const dispatcher = new Dispatcher(store, { schedule: [], timeoutMs: 1500, pollMs: 10 });
  t.after(async () => {
    await dispatcher.stop();
    store.close();
  });
  dispatcher.start();
  // Bastante antes de que venza el tiempo límite de los colgados.
  await waitFor(() => healthy.requests.length === 1, 700);
});

test("al detenerse espera la entrega en curso y ya no toma otras", async (t) => {
  const target = await receiver(t, (response) => setTimeout(() => response.writeHead(200).end(), 100));
  const { store, dispatcher } = dispatch(t, target.url, []);
  store.addEvent(1, "antes", {}, Buffer.from("x"));
  dispatcher.tick();
  await waitFor(() => target.requests.length === 1);
  const stopped = dispatcher.stop();
  store.addEvent(1, "despues", {}, Buffer.from("x"));
  dispatcher.tick();
  await stopped;
  assert.equal(store.event(1)!.status, "delivered");
  assert.equal(store.event(2)!.status, "pending");
  assert.equal(target.requests.length, 1);
});

test("acepta el esquema de la dirección escrito en mayúsculas", async () => {
  // El panel da por buena "HTTPS://…", así que la entrega tiene que intentar conectarse.
  assert.equal(await post("HTTPS://127.0.0.1:1/", {}, Buffer.from("x"), 1000), "no se pudo conectar (ECONNREFUSED)");
});

test("Reintentar mientras la entrega va en camino no se pierde si esa entrega falla", async (t) => {
  let held: ServerResponse | undefined;
  const target = await receiver(t, (response, count) => {
    if (count === 1) held = response;
    else response.writeHead(200).end();
  });
  // La siguiente espera es de 60 s: solo el reintento a mano explica un segundo envío inmediato.
  const { store, dispatcher } = dispatch(t, target.url, [60]);
  store.addEvent(1, "evt_1", {}, Buffer.from("x"));
  dispatcher.start();
  await waitFor(() => held !== undefined);
  assert.equal(store.retry(1), true);
  held!.writeHead(500).end();
  await waitFor(() => target.requests.length === 2, 1000);
});

test("un destino que contesta 101 es un fallo, no una entrega colgada", { timeout: 4000 }, async (t) => {
  const server = createServer((socket) =>
    socket.once("data", () => socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n")),
  );
  const sockets: Socket[] = [];
  server.on("connection", (socket) => sockets.push(socket));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  assert.equal(await post(url, {}, Buffer.from("x"), 1000), "respondió 101");
});

test("un nombre que resuelve a una IP vedada no recibe nada", async () => {
  // Sin red: se sustituye la resolución de nombres del sistema.
  const lookup = mock.method(dns, "lookup", (_name: string, _options: unknown, callback: Function) =>
    callback(null, [{ address: "169.254.169.254", family: 4 }]),
  );
  syncBuiltinESMExports();
  try {
    assert.match((await post("http://destino.example/", {}, Buffer.from("x"), 1000))!, /no permitida/);
  } finally {
    lookup.mock.restore();
    syncBuiltinESMExports();
  }
});
