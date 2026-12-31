import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createDestination, receiver, sendGithub, waitFor } from "./helpers.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** Arranca Recado como lo haría `npm start`, en otro proceso. */
async function launch(t: TestContext, env: Record<string, string>) {
  const child: ChildProcess = spawn(process.execPath, [MAIN], { env: { ...process.env, ...env } });
  t.after(() => child.kill("SIGKILL"));
  const exited = new Promise<number | null>((done) => child.once("exit", done));
  let output = "";
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  await waitFor(() => output.includes("Ctrl+C") || child.exitCode !== null);
  const [panelUrl = "", inUrl = ""] = output.match(/http:\/\/127\.0\.0\.1:\d+/g) ?? [];
  return { child, exited, panelUrl, inUrl, output: () => output };
}

function environment(t: TestContext): Record<string, string> {
  const directory = mkdtempSync(join(tmpdir(), "recado-e2e-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return {
    RECADO_DB: join(directory, "recado.db"),
    RECADO_IN_PORT: "0",
    RECADO_PANEL_PORT: "0",
    RECADO_RETRY_SECONDS: "0.2,0.2,0.2,0.2,0.2",
    RECADO_TIMEOUT_SECONDS: "5",
  };
}

test("apagarlo de golpe a mitad de una entrega no pierde nada", async (t) => {
  const env = environment(t);
  let healthy = false;
  // Mientras no está sano, el destino recibe y nunca contesta: la entrega queda a medias.
  const target = await receiver(t, (response) => {
    if (healthy) response.writeHead(200).end();
  });

  const first = await launch(t, env);
  await createDestination(first.panelUrl, { url: target.url });
  for (const id of ["a", "b", "c"]) assert.equal((await sendGithub(first.inUrl, id)).status, 202);
  await waitFor(() => target.requests.length === 3);
  first.child.kill("SIGKILL");
  await first.exited;

  healthy = true;
  const second = await launch(t, env);
  await waitFor(async () => (await (await fetch(`${second.panelUrl}/?estado=delivered`)).text()).includes("#3"));
  assert.equal(target.requests.length, 6);
  assert.equal((await sendGithub(second.inUrl, "a")).status, 200, "sigue recordando los repetidos");
});

test("Ctrl+C apaga limpio y un segundo Recado sobre la misma base no arranca", async (t) => {
  const env = environment(t);
  const first = await launch(t, env);
  const second = await launch(t, env);
  assert.equal(await second.exited, 1);
  assert.match(second.output(), /ya hay otro Recado/);
  first.child.kill("SIGINT");
  assert.equal(await first.exited, 0);
});
