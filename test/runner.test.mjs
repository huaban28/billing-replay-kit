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

test("late invoice.paid after a newer subscription.updated still grants credits", async () => {
  const h = createCorrectHandler();
  const sub = (id, created, status) => ({ id, type: "customer.subscription.updated", created,
    data: { object: { id: "sub_1", object: "subscription", customer: "cus_1", status } } });
  await h.handle(sub("evt_newer", 2000, "active"));
  await h.handle({ id: "evt_late_paid", type: "invoice.paid", created: 1000,
    data: { object: { id: "in_1", object: "invoice", customer: "cus_1", subscription: "sub_1" } } });
  assert.equal(h.getEntitlement("cus_1").credits, 1000);
});

test("a handler that throws does not dedupe away Stripe's retry", async () => {
  let calls = 0;
  const h = createCorrectHandler({ retrieveSubscription: async () => {
    if (++calls === 1) throw new Error("stripe api down");
    return { status: "active" };
  }});
  const evt = { id: "evt_retry", type: "customer.subscription.updated", created: 1000,
    data: { object: { id: "sub_1", object: "subscription", customer: "cus_1", status: "active" } } };
  await assert.rejects(() => h.handle(evt));
  await h.handle(evt); // retry of the same event id must be applied
  assert.equal(h.getEntitlement("cus_1").access, "granted");
});
