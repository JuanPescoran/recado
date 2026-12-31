import assert from "node:assert/strict";
import { test } from "node:test";
import { guardedLookup, isBlockedAddress, urlProblem } from "../src/net-guard.ts";

test("permite localhost y la red privada", () => {
  for (const url of ["http://localhost:3000/x", "http://127.0.0.1/x", "http://192.168.1.20/x", "https://example.com/h", "http://[::1]:3000/"]) {
    assert.equal(urlProblem(url), null, url);
  }
});

test("bloquea metadatos de nube y sus disfraces", () => {
  for (const url of ["http://169.254.169.254/latest", "http://[::ffff:169.254.169.254]/", "http://2852039166/", "http://0.0.0.0/", "http://[fe80::1]/"]) {
    assert.match(urlProblem(url)!, /no está permitida/, url);
  }
  assert.equal(isBlockedAddress("224.0.0.1"), true);
});

test("rechaza otros protocolos, credenciales y texto suelto", () => {
  for (const url of ["ftp://x/", "file:///etc/passwd", "http://a:b@host/", "no soy una dirección"]) {
    assert.notEqual(urlProblem(url), null, url);
  }
});

test("la resolución de nombres también revisa la IP", async () => {
  const resolve = (name: string, all: boolean) =>
    new Promise((done) => guardedLookup(name, { all }, (error, address) => done(error ? error.message : address)));
  assert.match(String(await resolve("169.254.169.254", true)), /no permitida/);
  assert.equal(await resolve("127.0.0.1", false), "127.0.0.1");
  assert.match(String(await resolve("no-existe.invalid", true)), /ENOTFOUND|EAI_AGAIN/);
});

test("bloquea también el prefijo NAT64 de uso local (RFC 8215)", () => {
  assert.match(urlProblem("http://[64:ff9b:1::a9fe:a9fe]/") ?? "permitida", /no está permitida/);
});
