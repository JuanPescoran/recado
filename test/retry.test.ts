import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SCHEDULE, nextDelayMs } from "../src/retry.ts";

test("cada espera es más larga que la anterior, incluso con el peor azar", () => {
  for (let attempt = 1; attempt < DEFAULT_SCHEDULE.length; attempt++) {
    assert.ok(nextDelayMs(DEFAULT_SCHEDULE, attempt + 1, 0)! > nextDelayMs(DEFAULT_SCHEDULE, attempt, 1)!);
  }
});

test("el azar queda entre -20 % y +20 %", () => {
  assert.equal(nextDelayMs([10], 1, 0), 8000);
  assert.equal(nextDelayMs([10], 1, 1), 12000);
});

test("al agotar los intentos no hay siguiente", () => {
  assert.equal(nextDelayMs([1, 2], 3), null);
});
