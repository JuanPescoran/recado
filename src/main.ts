import { startApp } from "./app.ts";
import { loadConfig } from "./config.ts";

try {
  const app = await startApp(loadConfig());
  console.log(`Recado encendido.\n  Panel:  ${app.panelUrl}\n  Avisos: ${app.inUrl}/in/<destino>\nCtrl+C para apagar.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      console.log("Apagando: espero las entregas en curso…");
      app.stop().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error("No se pudo apagar limpio:", error);
          process.exit(1);
        },
      );
    });
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`No se pudo arrancar: ${message.includes("locked") ? "ya hay otro Recado usando esa base de datos." : message}`);
  process.exit(1);
}
