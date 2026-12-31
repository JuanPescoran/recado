import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Config } from "./config.ts";
import { Dispatcher } from "./delivery.ts";
import { ingestHandler } from "./ingest.ts";
import { panelHandler } from "./panel.ts";
import { Store } from "./store.ts";

export type App = { inUrl: string; panelUrl: string; stop: () => Promise<void> };

// Solo esta computadora. Para recibir desde internet se expone con un túnel el puerto de avisos, nunca el del panel.
const HOST = "127.0.0.1";

async function listen(listener: RequestListener, port: number): Promise<{ server: Server; url: string }> {
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, listener);
  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(port, HOST, done);
  });
  return { server, url: `http://${HOST}:${(server.address() as AddressInfo).port}` };
}

function close(server: Server): Promise<void> {
  return new Promise((done) => {
    // Una conexión que no manda nada no cuenta como inactiva y trabaría el apagado: se corta tras un segundo.
    const force = setTimeout(() => server.closeAllConnections(), 1000);
    server.close(() => {
      clearTimeout(force);
      done();
    });
    server.closeIdleConnections();
  });
}

export async function startApp(config: Config): Promise<App> {
  const store = new Store(config.databasePath);
  const dispatcher = new Dispatcher(store, { schedule: config.schedule, timeoutMs: config.timeoutMs });
  const wake = () => setImmediate(() => dispatcher.tick());
  const ingest = await listen(ingestHandler(store, wake), config.inPort);
  const panel = await listen(panelHandler(store, () => ingest.url, wake), config.panelPort);
  dispatcher.start();

  return {
    inUrl: ingest.url,
    panelUrl: panel.url,
    async stop() {
      await Promise.all([close(ingest.server), close(panel.server), dispatcher.stop()]);
      store.close();
    },
  };
}
