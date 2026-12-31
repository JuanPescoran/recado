import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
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
