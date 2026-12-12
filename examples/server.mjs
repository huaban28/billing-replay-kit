// Example local server wrapping the correct handler, so you can try the
// HTTP endpoint mode. Swap in your own handler logic where marked.
//
//   node examples/server.mjs          # listens on 127.0.0.1:3000
//   node src/cli.mjs run --target http://127.0.0.1:3000/webhooks/stripe \
//     --entitlement-url http://127.0.0.1:3000/entitlement \
//     --reset-url http://127.0.0.1:3000/reset
//
// No signature verification here because events are synthetic and localhost
// only. Your production handler must still verify Stripe signatures.

import { createServer } from "node:http";
import { createCorrectHandler } from "../src/handlers.mjs";

let handler = createCorrectHandler(); // <-- your handler goes here

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "POST" && url.pathname === "/webhooks/stripe") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const result = handler.handle(JSON.parse(raw));
    return json(result?.status ?? 200, { received: true });
  }
  if (req.method === "GET" && url.pathname === "/entitlement") {
    return json(200, handler.getEntitlement(url.searchParams.get("customer")));
  }
  if (req.method === "POST" && url.pathname === "/reset") {
    handler = createCorrectHandler();
    return json(200, { reset: true });
  }
  return json(404, { error: "not found" });
});

server.listen(3000, "127.0.0.1", () => console.log("example server on http://127.0.0.1:3000"));
