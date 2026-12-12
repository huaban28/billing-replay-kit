// Two example handlers with the same interface:
//
//   createHandler() -> {
//     handle(event),              // your webhook logic (may be async)
//     getEntitlement(customerId), // -> { plan, access, credits, status }
//   }
//
// `buggy` is the handler an AI agent (or a tired human) typically writes:
// it trusts the payload status, never dedupes, and revokes on first failure.
// `correct` adds the three guards the scenarios check for.

const CREDITS_PER_PAYMENT = 1000;

function freshEntitlement() {
  return { plan: "free", access: "revoked", credits: 0, status: "none" };
}

export function createBuggyHandler() {
  const entitlements = new Map();
  const get = (customer) => {
    if (!entitlements.has(customer)) entitlements.set(customer, freshEntitlement());
    return entitlements.get(customer);
  };

  return {
    handle(event) {
      const obj = event.data.object;
      const ent = get(obj.customer);
      switch (event.type) {
        case "customer.subscription.created":
        case "customer.subscription.updated":
          // BUG: trusts payload status, even if this event is stale and
          // arrived after the subscription was deleted.
          if (obj.status === "active") {
            ent.plan = "pro";
            ent.access = "granted";
            ent.status = "active";
          }
          break;
        case "customer.subscription.deleted":
          ent.plan = "free";
          ent.access = "revoked";
          ent.status = "canceled";
          break;
        case "invoice.paid":
          // BUG: no idempotency — a redelivered event grants credits again.
          ent.plan = "pro";
          ent.access = "granted";
          ent.status = "active";
          ent.credits += CREDITS_PER_PAYMENT;
          break;
        case "invoice.payment_failed":
          // BUG: revokes immediately, no grace period for card retries.
          ent.plan = "free";
          ent.access = "revoked";
          ent.status = "past_due";
          break;
      }
      return { status: 200 };
    },
    getEntitlement(customer) {
      return { ...get(customer) };
    },
  };
}

export function createCorrectHandler() {
  const entitlements = new Map();
  const processedEventIds = new Set();
  const lastAppliedCreated = new Map(); // subscription id -> newest event.created applied
  const deletedSubscriptions = new Set();

  const get = (customer) => {
    if (!entitlements.has(customer)) entitlements.set(customer, freshEntitlement());
    return entitlements.get(customer);
  };

  return {
    handle(event) {
      // Guard 1: idempotency — Stripe delivers at-least-once.
      if (processedEventIds.has(event.id)) return { status: 200, deduped: true };
      processedEventIds.add(event.id);

      const obj = event.data.object;
      const ent = get(obj.customer);
      const subscriptionId = obj.object === "subscription" ? obj.id : obj.subscription;

      // Guard 2: ordering — ignore events older than the newest one already
      // applied for this subscription, and never resurrect a deleted sub.
      const last = lastAppliedCreated.get(subscriptionId) ?? -Infinity;
      if (event.created < last) return { status: 200, ignored: "stale" };
      if (deletedSubscriptions.has(subscriptionId) && event.type !== "customer.subscription.deleted") {
        return { status: 200, ignored: "subscription-deleted" };
      }
      lastAppliedCreated.set(subscriptionId, event.created);

      switch (event.type) {
        case "customer.subscription.created":
        case "customer.subscription.updated":
          if (obj.status === "active" || obj.status === "trialing") {
            ent.plan = "pro";
            ent.access = "granted";
            ent.status = obj.status;
          } else if (obj.status === "past_due") {
            ent.status = "past_due"; // grace: keep access
          } else if (obj.status === "canceled" || obj.status === "unpaid") {
            ent.plan = "free";
            ent.access = "revoked";
            ent.status = obj.status;
          }
          break;
        case "customer.subscription.deleted":
          deletedSubscriptions.add(subscriptionId);
          ent.plan = "free";
          ent.access = "revoked";
          ent.status = "canceled";
          break;
        case "invoice.paid":
          ent.plan = "pro";
          ent.access = "granted";
          ent.status = "active";
          ent.credits += CREDITS_PER_PAYMENT;
          break;
        case "invoice.payment_failed":
          ent.status = "past_due"; // grace: keep plan/access until retries end
          break;
      }
      return { status: 200 };
    },
    getEntitlement(customer) {
      return { ...get(customer) };
    },
  };
}
