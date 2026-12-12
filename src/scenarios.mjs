// Synthetic Stripe-like events. No real customers, payloads, keys, or payment calls.
// Shapes are intentionally minimal: only the fields a typical entitlement
// handler reads. `created` is a Unix timestamp (seconds), like Stripe's.

const T0 = 1_700_000_000; // fixed base time so runs are deterministic

function subscriptionEvent(id, type, createdOffset, status, customer = "cus_synthetic_1") {
  return {
    id,
    type,
    created: T0 + createdOffset,
    livemode: false,
    data: {
      object: {
        id: "sub_synthetic_1",
        object: "subscription",
        customer,
        status, // active | past_due | canceled | unpaid
        items: { data: [{ price: { id: "price_synthetic_pro", unit_amount: 2900, currency: "usd" } }] },
      },
    },
  };
}

function invoiceEvent(id, type, createdOffset, customer = "cus_synthetic_1") {
  return {
    id,
    type,
    created: T0 + createdOffset,
    livemode: false,
    data: {
      object: {
        id: `in_synthetic_${id.replace("evt_", "")}`,
        object: "invoice",
        customer,
        subscription: "sub_synthetic_1",
        amount_paid: type === "invoice.paid" ? 2900 : 0,
        currency: "usd",
        status: type === "invoice.paid" ? "paid" : "open",
      },
    },
  };
}

// Each scenario: ordered steps. A step may carry `expect`, a partial match
// against the entitlement AFTER that step is delivered:
//   { plan: "pro" | "free", access: "granted" | "revoked", credits: number, status: string }
// Checkpoints matter: grace-period behaviour is only visible mid-sequence.

export const scenarios = [
  {
    id: "duplicate-invoice-paid",
    title: "Duplicate invoice.paid delivery (same event id, delivered twice)",
    customer: "cus_synthetic_1",
    leak: "Credits granted twice for one payment — free usage you never sold.",
    fixHint: "Dedupe on event.id (store processed ids) before granting credits or extending access.",
    steps: [
      { event: subscriptionEvent("evt_dup_created", "customer.subscription.created", 0, "active"),
        expect: { plan: "pro", access: "granted" } },
      { event: invoiceEvent("evt_dup_paid", "invoice.paid", 10),
        expect: { plan: "pro", access: "granted", credits: 1000 } },
      // Stripe redelivers the exact same event (at-least-once delivery).
      { event: invoiceEvent("evt_dup_paid", "invoice.paid", 10),
        label: "redelivery of evt_dup_paid",
        expect: { plan: "pro", access: "granted", credits: 1000 } },
    ],
  },
  {
    id: "stale-update-after-cancel",
    title: "Stale subscription.updated(active) delivered after subscription.deleted",
    customer: "cus_synthetic_1",
    leak: "Canceled user silently regains paid access. At $29/mo that is $348/yr leaked per affected user (10 users = $3,480/yr) until someone notices. Illustrative math, not a customer claim.",
    fixHint: "Re-fetch the subscription from Stripe and apply its current state instead of trusting payload order; as a fallback, ignore subscription events older than the last applied one and never resurrect a deleted subscription id.",
    steps: [
      { event: subscriptionEvent("evt_stale_created", "customer.subscription.created", 0, "active"),
        expect: { plan: "pro", access: "granted" } },
      { event: invoiceEvent("evt_stale_paid", "invoice.paid", 10),
        expect: { plan: "pro", access: "granted", credits: 1000 } },
      // This update was *created* at T+60 but delivered late, after the delete.
      { event: subscriptionEvent("evt_stale_deleted", "customer.subscription.deleted", 3600, "canceled"),
        expect: { plan: "free", access: "revoked" } },
      { event: subscriptionEvent("evt_stale_updated", "customer.subscription.updated", 60, "active"),
        label: "stale update created at T+60, delivered after the delete",
        expect: { plan: "free", access: "revoked" } },
    ],
  },
  {
    id: "failed-renewal-grace",
    title: "Failed renewal: keep access during grace, revoke when subscription ends",
    customer: "cus_synthetic_1",
    leak: "Revoking on the first failed payment churns customers whose card would have succeeded on retry; never revoking leaks access after final failure.",
    fixHint: "On invoice.payment_failed / past_due, keep access during your grace window; revoke on subscription.deleted or status unpaid/canceled.",
    steps: [
      { event: subscriptionEvent("evt_grace_created", "customer.subscription.created", 0, "active"),
        expect: { plan: "pro", access: "granted" } },
      { event: invoiceEvent("evt_grace_paid", "invoice.paid", 10),
        expect: { plan: "pro", access: "granted", credits: 1000 } },
      { event: invoiceEvent("evt_grace_failed", "invoice.payment_failed", 2_592_000),
        label: "renewal payment fails (30 days later)",
        expect: { plan: "pro", access: "granted", status: "past_due" } },
      { event: subscriptionEvent("evt_grace_deleted", "customer.subscription.deleted", 2_592_000 + 604_800, "canceled"),
        label: "retries exhausted, subscription deleted (7 days later)",
        expect: { plan: "free", access: "revoked" } },
    ],
  },
  {
    id: "recovery-after-failure",
    title: "Recovery: payment succeeds on retry, access restored exactly once",
    customer: "cus_synthetic_1",
    leak: "A recovered customer left revoked is a support ticket and a refund risk; restoring twice double-grants credits.",
    fixHint: "invoice.paid after a failure should restore access and grant that period's credits once (dedupe still applies).",
    steps: [
      { event: subscriptionEvent("evt_rec_created", "customer.subscription.created", 0, "active") },
      { event: invoiceEvent("evt_rec_paid_1", "invoice.paid", 10),
        expect: { plan: "pro", access: "granted", credits: 1000 } },
      { event: invoiceEvent("evt_rec_failed", "invoice.payment_failed", 2_592_000) },
      { event: invoiceEvent("evt_rec_paid_2", "invoice.paid", 2_592_000 + 86_400),
        label: "retry succeeds a day later",
        expect: { plan: "pro", access: "granted", credits: 2000 } },
    ],
  },
];
