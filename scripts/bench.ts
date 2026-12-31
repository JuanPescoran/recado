/* Mide cuánto tarda Recado en contestar un aviso: firma, guardado en disco y respuesta. */
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

const TOTAL = 2000;
const CONCURRENCY = 20;
const SECRET = "clave-solo-para-medir";
const body = JSON.stringify({ datos: "x".repeat(1000) });
const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

// La base va en disco, como en el uso real.
const directory = mkdtempSync(join(tmpdir(), "recado-bench-"));
const app = await startApp({ ...loadConfig({}), databasePath: join(directory, "bench.db"), inPort: 0, panelPort: 0, schedule: [] });
await fetch(`${app.panelUrl}/destinos`, {
  method: "POST",
  headers: { origin: app.panelUrl },
  // El destino no existe: se mide solo la recepción.
  body: new URLSearchParams({ name: "medida", url: "http://127.0.0.1:1/", scheme: "github", secret: SECRET }),
  redirect: "manual",
});

const times: number[] = [];
let next = 0;
const started = performance.now();
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < TOTAL) {
      const delivery = String(next++);
      const before = performance.now();
      const response = await fetch(`${app.inUrl}/in/medida`, {
        method: "POST",
        headers: { "x-github-delivery": delivery, "x-hub-signature-256": signature },
        body,
      });
      await response.arrayBuffer();
      if (response.status !== 202) throw new Error(`respondió ${response.status}`);
      times.push(performance.now() - before);
    }
  }),
);
const seconds = (performance.now() - started) / 1000;
times.sort((a, b) => a - b);
const percentile = (p: number) => times[Math.floor((times.length - 1) * p)]!.toFixed(1);
console.log(`${TOTAL} avisos de 1 kB, ${CONCURRENCY} a la vez (${cpus()[0]?.model.trim()}, Node ${process.versions.node})`);
console.log(`${Math.round(TOTAL / seconds)} avisos/s · p50 ${percentile(0.5)} ms · p99 ${percentile(0.99)} ms`);

await app.stop();
rmSync(directory, { recursive: true, force: true });
