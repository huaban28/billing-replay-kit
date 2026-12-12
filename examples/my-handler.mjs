// Template: point the runner at YOUR handler.
//   node src/cli.mjs run --handler ./examples/my-handler.mjs
//
// Replace the body with a call into your real webhook logic and a read of
// your real entitlement record (DB row, cache, whatever your app checks
// before granting paid access). Keep the returned shape:
//   { plan: "pro"|"free", access: "granted"|"revoked", credits: number, status: string }

import { createCorrectHandler } from "../src/handlers.mjs";

export function createHandler() {
  // TODO: wire this to your app instead of the bundled correct handler.
  return createCorrectHandler();
}
