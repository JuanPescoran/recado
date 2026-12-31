import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Scheme } from "./signatures.ts";

export const STATUSES = ["pending", "delivered", "dead"] as const;
export type Status = (typeof STATUSES)[number];

export type Destination = { id: number; name: string; url: string; scheme: Scheme; secret: string };

export type EventSummary = {
  id: number;
  destination: string;
  key: string;
  status: Status;
  attempts: number;
  receivedAt: number;
  nextAttemptAt: number;
  deliveredAt: number | null;
  lastError: string | null;
};

export type EventDetail = EventSummary & { headers: Record<string, string>; body: Buffer };

/** Cuántos avisos muestra cada página del panel. */
export const PAGE_SIZE = 100;

export type DueEvent = { id: number; destinationId: number };

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS destinations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    scheme TEXT NOT NULL,
    secret TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    destination_id INTEGER NOT NULL REFERENCES destinations(id),
    key TEXT NOT NULL,
    headers TEXT NOT NULL,
    body BLOB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
    attempts INTEGER NOT NULL DEFAULT 0,
    received_at INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL,
    delivered_at INTEGER,
    last_error TEXT,
    UNIQUE (destination_id, key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS events_pending ON events (destination_id, next_attempt_at, id) WHERE status = 'pending';
  CREATE INDEX IF NOT EXISTS events_by_status ON events (status, id);
  DROP INDEX IF EXISTS events_due;
`;

const SUMMARY = `
  e.id, d.name AS destination, e.key, e.status, e.attempts, e.received_at AS receivedAt,
  e.next_attempt_at AS nextAttemptAt, e.delivered_at AS deliveredAt, e.last_error AS lastError
`;

export class Store {
  #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      // Los permisos se fijan antes de abrir: SQLite se los copia a su WAL, que también lleva las claves.
      closeSync(openSync(path, "a", 0o600));
      chmodSync(path, 0o600);
    }
    this.#db = new DatabaseSync(path);
    // EXCLUSIVE: un segundo Recado sobre el mismo archivo falla al abrir en vez de entregar todo dos veces.
    // FULL: el aviso está en disco antes de contestar, aunque se corte la luz.
    this.#db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    this.#db.exec(SCHEMA);
  }

  close(): void {
    this.#db.close();
  }

  /** Devuelve false si ya existe un destino con ese nombre. */
  createDestination({ name, url, scheme, secret }: Omit<Destination, "id">): boolean {
    const sql = "INSERT INTO destinations (name, url, scheme, secret) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO NOTHING";
    return this.#db.prepare(sql).run(name, url, scheme, secret).changes === 1;
  }

  destinationByName(name: string): Destination | undefined {
    return this.#db.prepare("SELECT * FROM destinations WHERE name = ?").get(name) as Destination | undefined;
  }

  destinationById(id: number): Destination | undefined {
    return this.#db.prepare("SELECT * FROM destinations WHERE id = ?").get(id) as Destination | undefined;
  }

  destinations(): Destination[] {
    return this.#db.prepare("SELECT * FROM destinations ORDER BY name").all() as Destination[];
  }

  /** Guarda un aviso. Devuelve false si ese destino ya tenía uno con la misma clave. */
  addEvent(destinationId: number, key: string, headers: Record<string, string>, body: Buffer, now = Date.now()): boolean {
    const sql = `INSERT INTO events (destination_id, key, headers, body, received_at, next_attempt_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (destination_id, key) DO NOTHING`;
    return this.#db.prepare(sql).run(destinationId, key, JSON.stringify(headers), body, now, now).changes === 1;
  }

  /**
   * Avisos a los que ya les toca, como mucho `perDestination` por destino para que uno caído no acapare.
   * Toma los primeros de cada destino con el índice: cuesta lo mismo con diez esperando que con veinte mil.
   */
  due(now: number, perDestination: number): DueEvent[] {
    const sql = `SELECT e.id, d.id AS destinationId FROM destinations d JOIN events e ON e.id IN (
        SELECT id FROM events WHERE destination_id = d.id AND status = 'pending' AND next_attempt_at <= ?
        ORDER BY next_attempt_at, id LIMIT ?
      ) ORDER BY e.next_attempt_at, e.id`;
    return this.#db.prepare(sql).all(now, perDestination) as DueEvent[];
  }

  event(id: number): EventDetail | undefined {
    const sql = `SELECT ${SUMMARY}, e.headers, e.body FROM events e
      JOIN destinations d ON d.id = e.destination_id WHERE e.id = ?`;
    const row = this.#db.prepare(sql).get(id) as (EventSummary & { headers: string; body: Uint8Array }) | undefined;
    return row && { ...row, headers: JSON.parse(row.headers) as Record<string, string>, body: Buffer.from(row.body) };
  }

  /** Los más recientes primero. `before` pide los anteriores a ese número de aviso. */
  events(status?: Status, before = Number.MAX_SAFE_INTEGER): EventSummary[] {
    const sql = `SELECT ${SUMMARY} FROM events e JOIN destinations d ON d.id = e.destination_id
      WHERE e.id < ? ${status ? "AND e.status = ?" : ""} ORDER BY e.id DESC LIMIT ${PAGE_SIZE}`;
    const params = status ? [before, status] : [before];
    return this.#db.prepare(sql).all(...params) as EventSummary[];
  }

  counts(): Record<Status, number> {
    const counts = { pending: 0, delivered: 0, dead: 0 };
    for (const row of this.#db.prepare("SELECT status, count(*) AS total FROM events GROUP BY status").all()) {
      counts[row.status as Status] = row.total as number;
    }
    return counts;
  }

  markDelivered(id: number, now = Date.now()): void {
    const sql = `UPDATE events SET status = 'delivered', attempts = attempts + 1, delivered_at = ?, last_error = NULL
      WHERE id = ?`;
    this.#db.prepare(sql).run(now, id);
  }

  /**
   * Anota un intento fallido. Sin `nextAttemptAt` el aviso queda aparte, en "dead". `scheduledAt` es la hora
   * que tenía al salir: si cambió, alguien pulsó Reintentar mientras tanto y esa petición se respeta.
   */
  markFailed(id: number, error: string, nextAttemptAt: number | null, scheduledAt: number | null = null): void {
    const sql = `UPDATE events SET attempts = attempts + 1, last_error = :error,
      status = iif(next_attempt_at = coalesce(:scheduledAt, next_attempt_at), :status, 'pending'),
      next_attempt_at = iif(next_attempt_at = coalesce(:scheduledAt, next_attempt_at),
        coalesce(:nextAttemptAt, next_attempt_at), next_attempt_at)
      WHERE id = :id`;
    const status = nextAttemptAt === null ? "dead" : "pending";
    this.#db.prepare(sql).run({ id, error, status, nextAttemptAt, scheduledAt });
  }

  /** Reintento a mano: un fallido vuelve a empezar su ciclo y uno en espera se adelanta. */
  retry(id: number, now = Date.now()): boolean {
    const sql = `UPDATE events SET attempts = iif(status = 'dead', 0, attempts), status = 'pending', next_attempt_at = ?
      WHERE id = ? AND status != 'delivered'`;
    return this.#db.prepare(sql).run(now, id).changes === 1;
  }
}
