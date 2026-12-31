import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Lee el cuerpo completo sin pasar de `limit` bytes. */
export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Lo que sobra se descarta sin guardarlo, para poder contestar 413 en vez de cortar la conexión.
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new HttpError(413, "El cuerpo es demasiado grande.");
  return Buffer.concat(chunks);
}

export function send(response: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8"): void {
  response.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" });
  response.end(body);
}

/** Envuelve un manejador para que un error nunca tumbe el proceso ni muestre detalles internos. */
export function handle(handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    handler(request, response).catch((error: unknown) => {
      if (!(error instanceof HttpError)) console.error(error);
      if (response.headersSent || response.destroyed) return void response.destroy();
      if (error instanceof HttpError) return send(response, error.status, error.message);
      send(response, 500, "Error interno.");
    });
  };
}
