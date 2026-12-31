import assert from "node:assert/strict";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type AddressInfo, type Socket } from "node:net";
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
  assert.equal(await post("http://127.0.0.1:1/", {}, Buffer.from("x"), 1000), "ECONNREFUSED");
  assert.match((await post("http://169.254.169.254/", {}, Buffer.from("x"), 1000))!, /no está permitida/);
  assert.match((await post(elsewhere.url, { "x-mala": "a\nb" }, Buffer.from("x"), 1000))!, /ERR_INVALID_CHAR/);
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

test("al parar espera las entregas que ya salieron", async (t) => {
  const target = await receiver(t, (response) => setTimeout(() => response.writeHead(200).end(), 100));
  const { store, dispatcher } = dispatch(t, target.url, []);
  store.addEvent(1, "k", {}, Buffer.from("x"));
  dispatcher.tick();
  await dispatcher.stop();
  assert.equal(store.counts().delivered, 1);
});

test("un destino lento no recibe más de 4 a la vez", async (t) => {
  const target = await receiver(t, () => {});
  const { store, dispatcher } = dispatch(t, target.url, []);
  for (let n = 0; n < 10; n++) store.addEvent(1, `k${n}`, {}, Buffer.from("x"));
  dispatcher.start();
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(target.requests.length, 4);
});
