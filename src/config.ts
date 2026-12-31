import { DEFAULT_SCHEDULE } from "./retry.ts";

export type Config = {
  databasePath: string;
  inPort: number;
  panelPort: number;
  schedule: number[];
  timeoutMs: number;
};

function number(name: string, value: string, min: number, max: number, integer = false): number {
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed) || (integer && !Number.isInteger(parsed)) || parsed < min || parsed > max) {
    throw new Error(`${name} debe ser un número entre ${min} y ${max}, no "${value}".`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    databasePath: env.RECADO_DB || "data/recado.db",
    inPort: number("RECADO_IN_PORT", env.RECADO_IN_PORT || "8787", 0, 65535, true),
    panelPort: number("RECADO_PANEL_PORT", env.RECADO_PANEL_PORT || "8788", 0, 65535, true),
    schedule: env.RECADO_RETRY_SECONDS
      ? env.RECADO_RETRY_SECONDS.split(",").map((part) => number("RECADO_RETRY_SECONDS", part, 0.01, 604800))
      : DEFAULT_SCHEDULE,
    timeoutMs: number("RECADO_TIMEOUT_SECONDS", env.RECADO_TIMEOUT_SECONDS || "10", 0.1, 300) * 1000,
  };
}
