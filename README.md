# Billing Replay

**Your agent edited the Stripe webhook. Did it just give canceled users free access?**

Stripe delivers webhook events at-least-once, sometimes out of order. A stale
`customer.subscription.updated` (status: `active`) arriving *after*
`customer.subscription.deleted` can quietly restore a canceled user's
entitlement — and nothing errors. Your logs say 200 OK. Your revenue leaks.

Billing Replay fires synthetic event sequences at your handler and asserts the
**entitlement state** after each step, not just the HTTP status.

> **Synthetic only.** Every event in this repo is fabricated (`cus_synthetic_1`,
> `livemode: false`). No production payloads, no real payment calls, no hosted
> relay, no credentials. The CLI refuses non-localhost targets. Dollar figures
> are illustrative math, not customer claims.

## 60-second demo

Requires Node ≥ 18. Zero dependencies — nothing to install.

```bash
git clone https://github.com/huaban28/billing-replay-kit.git && cd billing-replay-kit
node src/cli.mjs demo        # or: npm run demo
```

You will watch a bundled **buggy handler** (trusts payload status, no dedupe,
no grace period — the handler an AI agent typically writes) fail 3 of 4
sequences while returning HTTP 200 every time, then a **correct handler**
pass all 4:

```
❌ FAIL — duplicate-invoice-paid        credits 1000 → 2000 on redelivery
❌ FAIL — stale-update-after-cancel     canceled user back on plan=pro
❌ FAIL — failed-renewal-grace          access revoked on first failure
✅ PASS — recovery-after-failure
```

At $29/mo, one silently-restored canceled user leaks **$348/yr**; ten leak
**$3,480/yr** — until someone notices. Full captured output:
[sample-report.md](sample-report.md).

## Run it against your handler

### Option A: in-process adapter (recommended for CI)

Export a factory that wires the runner to your real webhook logic and your
real entitlement record (see [examples/my-handler.mjs](examples/my-handler.mjs)):

```js
export function createHandler() {
  return {
    handle: (event) => myWebhookLogic(event),          // may be async
    getEntitlement: (customerId) => readEntitlement(customerId),
    // -> { plan: "pro"|"free", access: "granted"|"revoked", credits: number, status: string }
  };
}
```

```bash
node src/cli.mjs run --handler ./my-handler.mjs            # exit 1 on any FAIL
node src/cli.mjs run --handler ./my-handler.mjs --scenario stale-update-after-cancel
```

### Option B: local HTTP endpoint

Your dev server exposes the webhook plus a tiny entitlement read
([examples/server.mjs](examples/server.mjs) is a working reference):

```bash
node examples/server.mjs   # terminal 1
node src/cli.mjs run \
  --target http://127.0.0.1:3000/webhooks/stripe \
  --entitlement-url http://127.0.0.1:3000/entitlement \
  --reset-url http://127.0.0.1:3000/reset
```

Localhost only, by design. Note the example server skips signature
verification because the events are synthetic — your production handler must
still verify Stripe signatures.

### CI

Copy [.github/workflows/example.yml](.github/workflows/example.yml). A billing
regression fails the build; no `npm install` step needed.

## Scenarios in this free runner

| Scenario | Sequence | What it proves |
|---|---|---|
| `duplicate-invoice-paid` | `invoice.paid` delivered twice, same event id | Credits/access granted exactly once (idempotency) |
| `stale-update-after-cancel` | `subscription.deleted`, then a stale `subscription.updated(active)` created earlier | Canceled access is never resurrected (ordering guard) |
| `failed-renewal-grace` | `invoice.payment_failed`, then `subscription.deleted` after retries | Access kept during grace, revoked at the end |
| `recovery-after-failure` | failure, then `invoice.paid` on retry | Access restored exactly once |

The correct handler in [src/handlers.mjs](src/handlers.mjs) shows the guards
that pass: dedupe on `event.id` (marked processed only *after* handling
succeeds, so a thrown handler doesn't lose Stripe's retry), re-fetch the
subscription's current state from Stripe instead of trusting payload order
(timestamp ordering is only the no-client fallback, and only for
subscription-status events — a late `invoice.paid` still grants its
credits), never resurrect a deleted subscription, and keep access during
the `past_due` grace window.

Stripe only, for now — Lemon Squeezy / Paddle / Polar sequences are not
covered yet.

## Why not just the Stripe CLI?

`stripe trigger` / `stripe listen` send you individual events. They don't
assert what your entitlement record should say after an out-of-order or
redelivered *sequence*, and they don't fail your CI when a handler edit
resurrects a canceled user. That assertion layer is this repo.

## Free vs paid

- **Free (this repo):** the runner, the four scenarios above, buggy + correct
  example handlers, HTTP and in-process adapters, CI example. MIT.
- **Paid pack ($79 one-time, in validation):** the curated, maintained
  sequence library — plan downgrade/upgrade mid-cycle, trial-end races,
  checkout/session races, seat-quantity changes, `invoice.paid` vs
  subscription-status ordering variants — plus entitlement adapter templates
  for common stacks and a PR-ready report. The pack is the maintained
  knowledge of which sequences actually break billing, as executable
  fixtures, updated when Stripe changes event shapes.

## What this is not

- Not a Stripe emulator and not a hosted relay. It never touches production
  payloads or makes real payment calls; everything runs in your CI.
- Not a guarantee your billing is correct. It proves the sequences in the
  pack behave against your handler. Signature verification, tax, proration
  math, and dunning emails are still yours.

## Why not just ask your AI to write tests?

Your AI can write a webhook test. It doesn't know which sequences Stripe
actually delivers out of order, what your entitlement record should say
after each checkpoint, or when Stripe changes event shapes. The scenarios
are that knowledge, executable. (And when your agent edits the handler,
this is the check that catches it resurrecting canceled users.)

## Develop

```bash
npm test          # node --test: buggy fails 3, correct passes 4, all HTTP 200
npm run demo
```

Built by Petalworks. Feedback and "this sequence bit me" reports welcome —
especially from solo SaaS builders with live Stripe subscriptions.


## Waitlist

Want launch/update news? [Join the waitlist](https://petalworks.pages.dev/waitlist/?product=billing-replay&source=github-billing-replay) — one welcome email, then only real news. No spam, unsubscribe anytime.
