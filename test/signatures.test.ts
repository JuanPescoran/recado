import assert from "node:assert/strict";
import { test } from "node:test";
import { sign } from "@octokit/webhooks-methods";
import { Webhook } from "standardwebhooks";
import Stripe from "stripe";
import { resign, secretProblem, verify } from "../src/signatures.ts";

const NOW = Math.floor(Date.now() / 1000);
const secret = "un-secreto-bien-largo";
const standardSecret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const body = Buffer.from('{"id":"evt_1","monto":"10.50","nota":"ñandú"}');

test("GitHub: acepta el vector publicado en su documentación", () => {
  const headers = {
    "x-hub-signature-256": "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    "x-github-delivery": "abc",
  };
  const result = verify("github", "It's a Secret to Everybody", headers, Buffer.from("Hello, World!"));
  assert.deepEqual(result, { ok: true, key: "abc" });
});

test("GitHub: acepta lo que firma la librería oficial y rechaza un cuerpo cambiado", async () => {
  const headers = { "x-hub-signature-256": await sign(secret, body.toString()), "x-github-delivery": "d1" };
  assert.equal(verify("github", secret, headers, body).ok, true);
  assert.equal(verify("github", secret, headers, Buffer.from(body + " ")).ok, false);
  assert.equal(verify("github", "otro-secreto-distinto", headers, body).ok, false);
  assert.equal(verify("github", secret, {}, body).ok, false);
});

test("Stripe: acepta lo que firma la librería oficial y usa el id del evento", () => {
  const signature = Stripe.webhooks.generateTestHeaderString({ payload: body.toString(), secret, timestamp: NOW });
  assert.deepEqual(verify("stripe", secret, { "stripe-signature": signature }, body, NOW), { ok: true, key: "evt_1" });
});

test("Stripe: rechaza una firma vencida y un evento sin id", () => {
  const old = Stripe.webhooks.generateTestHeaderString({ payload: body.toString(), secret, timestamp: NOW - 301 });
  assert.deepEqual(verify("stripe", secret, { "stripe-signature": old }, body, NOW), { ok: false, reason: "firma vencida" });
  const anonymous = Buffer.from("null");
  const signature = Stripe.webhooks.generateTestHeaderString({ payload: "null", secret, timestamp: NOW });
  assert.equal(verify("stripe", secret, { "stripe-signature": signature }, anonymous, NOW).ok, false);
});

test("Standard Webhooks: coincide con la librería oficial en los dos sentidos", () => {
  const oracle = new Webhook(standardSecret);
  const headers = {
    "webhook-id": "msg_1",
    "webhook-timestamp": String(NOW),
    "webhook-signature": `v1,basura ${oracle.sign("msg_1", new Date(NOW * 1000), body.toString())}`,
  };
  assert.deepEqual(verify("standard", standardSecret, headers, body, NOW), { ok: true, key: "msg_1" });
  const ours = resign("standard", standardSecret, "msg_1", body, NOW);
  assert.doesNotThrow(() => oracle.verify(body.toString(), { "webhook-id": "msg_1", ...ours }));
  assert.equal(verify("standard", standardSecret, { ...headers, "webhook-id": "msg_2" }, body, NOW).ok, false);
  assert.equal(verify("standard", standardSecret, headers, body, NOW + 301).ok, false);
});

test("volver a firmar deja una firma que el destino puede verificar", () => {
  const headers = resign("stripe", secret, "evt_1", body);
  assert.doesNotThrow(() => Stripe.webhooks.constructEvent(body, headers["stripe-signature"]!, secret));
  assert.deepEqual(resign("github", secret, "d1", body), {});
});

test("rechaza claves débiles o con formato equivocado", () => {
  assert.match(secretProblem("github", "corta")!, /16/);
  assert.match(secretProblem("standard", secret)!, /whsec_/);
  assert.equal(secretProblem("standard", standardSecret), null);
  assert.equal(secretProblem("stripe", secret), null);
});

test("GitHub: sin identificador de entrega, dos cuerpos iguales son el mismo aviso", async () => {
  const key = async (text: string) => {
    const result = verify("github", secret, { "x-hub-signature-256": await sign(secret, text) }, Buffer.from(text));
    assert.ok(result.ok);
    return result.key;
  };
  assert.equal(await key("uno"), await key("uno"));
  assert.notEqual(await key("uno"), await key("dos"));
});

test("Stripe: un cuerpo bien firmado que no es JSON se rechaza sin romperse", () => {
  const signature = Stripe.webhooks.generateTestHeaderString({ payload: "no es json", secret, timestamp: NOW });
  const result = verify("stripe", secret, { "stripe-signature": signature }, Buffer.from("no es json"), NOW);
  assert.deepEqual(result, { ok: false, reason: "el evento no trae id" });
});
