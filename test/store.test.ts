import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Store } from "../src/store.ts";

const destination = { name: "tienda", url: "http://127.0.0.1:1/", scheme: "github", secret: "x".repeat(20) } as const;

function temporaryPath(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "recado-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "datos", "recado.db");
}

function withEvent(path = ":memory:"): { store: Store; id: number } {
  const store = new Store(path);
  store.createDestination(destination);
  store.addEvent(store.destinationByName("tienda")!.id, "k1", { "content-type": "text/plain" }, Buffer.from([0, 255, 10]), 1000);
  return { store, id: store.events()[0]!.id };
}

test("no repite nombres de destino ni avisos con la misma clave", () => {
  const { store } = withEvent();
  assert.equal(store.createDestination(destination), false);
  assert.equal(store.addEvent(store.destinations()[0]!.id, "k1", {}, Buffer.from("otro")), false);
  assert.equal(store.events().length, 1);
});

test("lo guardado sigue ahí al volver a abrir, byte por byte, y el archivo es privado", (t) => {
  const path = temporaryPath(t);
  withEvent(path).store.close();
  const store = new Store(path);
  t.after(() => store.close());
  assert.deepEqual([...store.event(1)!.body], [0, 255, 10]);
  assert.equal(store.destinations()[0]!.secret, destination.secret);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("un segundo proceso no puede abrir la misma base", (t) => {
  const path = temporaryPath(t);
  const first = new Store(path);
  t.after(() => first.close());
  assert.throws(() => new Store(path), /locked/);
});

test("un fallo reprograma o aparta, y el reintento a mano lo recupera", () => {
  const { store, id } = withEvent();
  store.markFailed(id, "respondió 500", 5000);
  assert.deepEqual(store.due(4999, 4), []);
  assert.equal(store.due(5000, 4).length, 1);
  store.markFailed(id, "respondió 500", null);
  assert.deepEqual(store.counts(), { pending: 0, delivered: 0, dead: 1 });
  assert.equal(store.retry(id, 6000), true);
  assert.equal(store.event(id)!.attempts, 0);
  assert.equal(store.events("pending").length, 1);
});

test("lo entregado no se reintenta", () => {
  const { store, id } = withEvent();
  store.markDelivered(id);
  assert.equal(store.retry(id), false);
  assert.equal(store.events("delivered").length, 1);
});

test("limita cuántos avisos salen a la vez por destino", () => {
  const { store } = withEvent();
  for (const key of ["a", "b", "c"]) store.addEvent(1, key, {}, Buffer.from("x"), 1000);
  assert.equal(store.due(2000, 2).length, 2);
});

test("los archivos auxiliares de la base, que también llevan la clave, son privados", (t) => {
  const previous = process.umask(0o022);
  t.after(() => process.umask(previous));
  const path = temporaryPath(t);
  // Una carpeta que ya existía y que otros usuarios pueden leer, como la que se elija con RECADO_DB.
  mkdirSync(dirname(path), { mode: 0o755 });
  const { store } = withEvent(path);
  t.after(() => store.close());
  const wal = `${path}-wal`;
  assert.ok(readFileSync(wal).includes(destination.secret), "la clave está en el WAL");
  assert.equal(statSync(wal).mode & 0o077, 0, `permisos del WAL: ${(statSync(wal).mode & 0o777).toString(8)}`);
});

test("Reintentar durante el último intento evita que el aviso quede apartado", () => {
  const { store, id } = withEvent();
  store.retry(id, 2000);
  store.markFailed(id, "respondió 500", null, 1000);
  assert.equal(store.event(id)!.status, "pending");
});

/** Milisegundos de la vuelta más rápida entre varias, para que un proceso ajeno no ensucie la medida. */
function fastest(work: () => void): number {
  const times = Array.from({ length: 30 }, () => {
    const started = performance.now();
    work();
    return performance.now() - started;
  });
  return Math.min(...times);
}

test("buscar qué toca entregar cuesta lo mismo con 500 avisos esperando que con 20 000", () => {
  const { store } = withEvent();
  const fill = (from: number, to: number) => {
    for (let n = from; n < to; n++) store.addEvent(1, `n${n}`, {}, Buffer.from("x"), 1000);
  };
  fill(0, 500);
  const small = fastest(() => store.due(2000, 4));
  fill(500, 20_000);
  const large = fastest(() => store.due(2000, 4));
  // Con 40 veces más avisos se acepta hasta el triple; si recorriera la cola entera serían unas 40 veces.
  assert.ok(large < Math.max(small * 3, 0.2), `pasó de ${small.toFixed(3)} a ${large.toFixed(3)} ms`);
});

test("abre una base hecha con la primera versión sin perder lo pendiente", (t) => {
  const path = temporaryPath(t);
  withEvent(path).store.close();
  const previous = new DatabaseSync(path);
  previous.exec("DROP INDEX events_pending; DROP INDEX events_by_status; CREATE INDEX events_due ON events (status, next_attempt_at)");
  previous.close();
  const store = new Store(path);
  t.after(() => store.close());
  assert.deepEqual(store.due(2000, 4).map(({ id }) => id), [1]);
});

test("una copia de la carpeta de datos sirve de respaldo", (t) => {
  const path = temporaryPath(t);
  const { store } = withEvent(path);
  store.close();
  const copy = join(dirname(dirname(path)), "copia");
  cpSync(dirname(path), copy, { recursive: true });
  rmSync(dirname(path), { recursive: true });
  const restored = new Store(join(copy, "recado.db"));
  t.after(() => restored.close());
  assert.equal(restored.counts().pending, 1);
  assert.equal(restored.destinations()[0]!.secret, destination.secret);
});
