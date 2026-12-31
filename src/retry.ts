/** Esperas en segundos entre intentos: 10 s, 1 min, 5 min, 30 min, 2 h, 5 h y 12 h (8 intentos, unas 20 h). */
export const DEFAULT_SCHEDULE = [10, 60, 300, 1800, 7200, 18000, 43200];

/**
 * Milisegundos hasta el siguiente intento, con ±20 % de azar para que no salgan todos a la vez.
 * Devuelve null cuando ya no quedan intentos.
 */
export function nextDelayMs(schedule: number[], attemptsMade: number, random = Math.random()): number | null {
  const seconds = schedule[attemptsMade - 1];
  return seconds === undefined ? null : Math.round(seconds * 1000 * (0.8 + random * 0.4));
}
