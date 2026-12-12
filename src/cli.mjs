#!/usr/bin/env node
// billing-replay CLI
//   node src/cli.mjs demo
//   node src/cli.mjs run --handler correct|buggy|./my-handler.mjs [--scenario <id>]
//   node src/cli.mjs run --target http://127.0.0.1:3000/webhooks/stripe \
//        --entitlement-url http://127.0.0.1:3000/entitlement [--reset-url ...]
//
// Exit codes: demo = 0 iff the buggy handler FAILS and the correct handler
// PASSES. run = 0 iff every selected scenario passes (use this in CI).

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scenarios } from "./scenarios.mjs";
import { createBuggyHandler, createCorrectHandler } from "./handlers.mjs";
import { runScenarios, formatReport, functionTarget, httpTarget } from "./runner.mjs";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      console.error(`Missing value for ${argv[i]}`);
      process.exit(2);
    }
    args[argv[i].slice(2)] = value;
    i++;
  }
  return args;
}

function assertLocal(urlString, flag) {
  const url = new URL(urlString);
  if (!["localhost", "127.0.0.1", "::1"].includes(url.hostname.replace(/^\[|\]$/g, ""))) {
    console.error(`Refusing --${flag} ${urlString}: Billing Replay only fires synthetic events at localhost.`);
    process.exit(2);
  }
  return urlString;
}

async function loadHandlerFactory(spec) {
  if (spec === "buggy") return { label: "bundled buggy handler", create: createBuggyHandler };
  if (spec === "correct") return { label: "bundled correct handler", create: createCorrectHandler };
  const mod = await import(pathToFileURL(resolve(spec)).href);
  const create = mod.createHandler ?? mod.default;
  if (typeof create !== "function") {
    console.error(`${spec} must export createHandler() (or a default factory) returning { handle, getEntitlement }.`);
    process.exit(2);
  }
  return { label: spec, create };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const selected = args.scenario ? scenarios.filter((s) => s.id === args.scenario) : scenarios;
  if (!selected.length) {
    console.error(`Unknown scenario "${args.scenario}". Available: ${scenarios.map((s) => s.id).join(", ")}`);
    process.exit(2);
  }

  if (command === "demo") {
    console.log("=== 1/2 The buggy handler (trusts payload, no dedupe, no grace) ===\n");
    const buggy = await runScenarios(functionTarget("buggy", createBuggyHandler), selected);
    console.log(formatReport("buggy handler", buggy));
    console.log("=== 2/2 The correct handler (dedupe + stale guard + grace) ===\n");
    const correct = await runScenarios(functionTarget("correct", createCorrectHandler), selected);
    console.log(formatReport("correct handler", correct));

    const buggyFails = buggy.some((r) => !r.passed);
    const correctPasses = correct.every((r) => r.passed);
    console.log(
      buggyFails && correctPasses
        ? "Demo verdict: buggy handler FAILS (as expected), correct handler PASSES. Note every buggy response was HTTP 200 — status checks would have shipped this."
        : "Demo verdict: UNEXPECTED — the demo itself is broken. Please report this."
    );
    process.exit(buggyFails && correctPasses ? 0 : 1);
  }

  if (command === "run") {
    let target;
    if (args.target) {
      if (!args["entitlement-url"]) {
        console.error("--target also needs --entitlement-url so the runner can read entitlement state (that is the whole point).");
        process.exit(2);
      }
      target = httpTarget(args.target, {
        target: assertLocal(args.target, "target"),
        entitlementUrl: assertLocal(args["entitlement-url"], "entitlement-url"),
        resetUrl: args["reset-url"] ? assertLocal(args["reset-url"], "reset-url") : undefined,
      });
    } else {
      const { label, create } = await loadHandlerFactory(args.handler ?? "correct");
      target = functionTarget(label, create);
    }
    const results = await runScenarios(target, selected);
    console.log(formatReport(target.label, results));
    process.exit(results.every((r) => r.passed) ? 0 : 1);
  }

  console.log("Usage:\n  node src/cli.mjs demo\n  node src/cli.mjs run --handler correct|buggy|./my-handler.mjs [--scenario <id>]\n  node src/cli.mjs run --target http://127.0.0.1:3000/webhooks/stripe --entitlement-url http://127.0.0.1:3000/entitlement");
  process.exit(command ? 2 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
