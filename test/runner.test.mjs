import { test } from "node:test";
import assert from "node:assert/strict";
import { scenarios } from "../src/scenarios.mjs";
import { createBuggyHandler, createCorrectHandler } from "../src/handlers.mjs";
import { runScenarios, functionTarget } from "../src/runner.mjs";

test("correct handler passes every scenario", async () => {
  const results = await runScenarios(functionTarget("correct", createCorrectHandler), scenarios);
  assert.deepEqual(results.filter((r) => !r.passed).map((r) => r.scenario.id), []);
});

test("buggy handler fails duplicate, stale-after-cancel, and grace", async () => {
  const results = await runScenarios(functionTarget("buggy", createBuggyHandler), scenarios);
  const failed = results.filter((r) => !r.passed).map((r) => r.scenario.id).sort();
  assert.deepEqual(failed, ["duplicate-invoice-paid", "failed-renewal-grace", "stale-update-after-cancel"]);
});

test("buggy handler still returns HTTP 200 on the leaking steps", async () => {
  const results = await runScenarios(functionTarget("buggy", createBuggyHandler), scenarios);
  for (const r of results) for (const t of r.trace) assert.equal(t.httpStatus, 200);
});
