import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

export const SCHEMES = ["github", "stripe", "standard"] as const;
export type Scheme = (typeof SCHEMES)[number];

/** Margen aceptado entre la hora firmada y la de esta computadora, para frenar repeticiones. */
export const TOLERANCE_SECONDS = 300;

export type Verification = { ok: true; key: string } | { ok: false; reason: string };

const fail = (reason: string): Verification => ({ ok: false, reason });

export function isScheme(value: string): value is Scheme {
  return (SCHEMES as readonly string[]).includes(value);
}

/** Explica por qué una clave no sirve para un esquema, o devuelve null si sirve. */
export function secretProblem(scheme: Scheme, secret: string): string | null {
  if (secret.length < 16) return "La clave debe tener al menos 16 caracteres.";
  if (scheme === "standard" && !/^whsec_[A-Za-z0-9+/]{32,}={0,2}$/.test(secret)) {
    return "La clave Standard Webhooks empieza con whsec_ y sigue en base64.";
  }
  return null;
}

function header(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  return typeof value === "string" ? value : "";
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function fresh(timestamp: string, now: number): boolean {
  return /^\d+$/.test(timestamp) && Math.abs(now - Number(timestamp)) <= TOLERANCE_SECONDS;
}

function githubSignature(secret: string, body: Buffer): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function stripeSignature(secret: string, timestamp: string, body: Buffer): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
}

function standardSignature(secret: string, id: string, timestamp: string, body: Buffer): string {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest("base64")}`;
}

function jsonId(body: Buffer): string {
  try {
    const id = (JSON.parse(body.toString("utf8")) as { id?: unknown } | null)?.id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

/**
 * Comprueba la firma sobre los bytes tal como llegaron y devuelve la clave que identifica el aviso,
 * para no entregarlo dos veces.
 */
export function verify(
  scheme: Scheme,
  secret: string,
  headers: IncomingHttpHeaders,
  body: Buffer,
  now = Math.floor(Date.now() / 1000),
): Verification {
  if (scheme === "github") {
    if (!sameText(header(headers, "x-hub-signature-256"), githubSignature(secret, body))) {
      return fail("firma inválida");
    }
    const key = header(headers, "x-github-delivery") || createHash("sha256").update(body).digest("hex");
    return { ok: true, key };
  }

  if (scheme === "stripe") {
    const parts = header(headers, "stripe-signature").split(",").map((part) => part.trim().split("="));
    const timestamp = parts.find(([name]) => name === "t")?.[1] ?? "";
    const expected = stripeSignature(secret, timestamp, body);
    if (!parts.some(([name, value]) => name === "v1" && sameText(value ?? "", expected))) {
      return fail("firma inválida");
    }
    if (!fresh(timestamp, now)) return fail("firma vencida");
    const key = jsonId(body);
    return key ? { ok: true, key } : fail("el evento no trae id");
  }

  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  const expected = standardSignature(secret, id, timestamp, body);
  if (!id || !header(headers, "webhook-signature").split(" ").some((given) => sameText(given, expected))) {
    return fail("firma inválida");
  }
  return fresh(timestamp, now) ? { ok: true, key: id } : fail("firma vencida");
}

/**
 * Cabeceras de firma para una entrega. Stripe y Standard Webhooks firman la hora, así que un reintento
 * horas después llegaría vencido: se vuelve a firmar con la misma clave. GitHub no firma la hora y
 * conserva la firma original.
 */
export function resign(
  scheme: Scheme,
  secret: string,
  key: string,
  body: Buffer,
  now = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const timestamp = String(now);
  if (scheme === "stripe") {
    return { "stripe-signature": `t=${timestamp},v1=${stripeSignature(secret, timestamp, body)}` };
  }
  if (scheme === "standard") {
    return { "webhook-timestamp": timestamp, "webhook-signature": standardSignature(secret, key, timestamp, body) };
  }
  return {};
}
