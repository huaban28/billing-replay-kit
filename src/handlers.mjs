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

export function createCorrectHandler({ retrieveSubscription } = {}) {
  const entitlements = new Map();
  const processedEventIds = new Set();
  // Ordering guard applies to subscription-status events only. Invoice
  // events are a different stream: a late invoice.paid must still grant
  // the credits the customer paid for, even if a newer subscription
  // event was already applied.
  const lastAppliedSubscriptionCreated = new Map();
  const deletedSubscriptions = new Set();

  const get = (customer) => {
    if (!entitlements.has(customer)) entitlements.set(customer, freshEntitlement());
    return entitlements.get(customer);
  };

  return {
    async handle(event) {
      // Guard 1: idempotency — Stripe delivers at-least-once. Mark the
      // event processed only AFTER it succeeds, so if handling throws,
      // Stripe's retry is not deduped away and the event is not lost.
      if (processedEventIds.has(event.id)) return { status: 200, deduped: true };

      const obj = event.data.object;
      const ent = get(obj.customer);
      const subscriptionId = obj.object === "subscription" ? obj.id : obj.subscription;
      const isSubscriptionEvent = event.type.startsWith("customer.subscription.");

      if (isSubscriptionEvent) {
        // Guard 2 (preferred): do not trust payload state or delivery
        // order — re-fetch the subscription's current state from Stripe
        // and apply that. Pass { retrieveSubscription: (id) =>
        // stripe.subscriptions.retrieve(id) } in production.
        // Fallback when no client is wired (this demo): ignore
        // subscription events older than the newest one applied, and
        // never resurrect a deleted subscription id.
        let status = obj.status;
        if (retrieveSubscription) {
          const current = await retrieveSubscription(subscriptionId);
          status = current.status;
        } else {
          const last = lastAppliedSubscriptionCreated.get(subscriptionId) ?? -Infinity;
          if (event.created < last) {
            processedEventIds.add(event.id);
            return { status: 200, ignored: "stale" };
          }
          if (deletedSubscriptions.has(subscriptionId) && event.type !== "customer.subscription.deleted") {
            processedEventIds.add(event.id);
            return { status: 200, ignored: "subscription-deleted" };
          }
          lastAppliedSubscriptionCreated.set(subscriptionId, event.created);
        }

        if (event.type === "customer.subscription.deleted" || status === "canceled" || status === "unpaid") {
          deletedSubscriptions.add(subscriptionId);
          ent.plan = "free";
          ent.access = "revoked";
          ent.status = "canceled";
        } else if (status === "active" || status === "trialing") {
          ent.plan = "pro";
          ent.access = "granted";
          ent.status = status;
        } else if (status === "past_due") {
          ent.status = "past_due"; // grace: keep access
        }
      } else if (event.type === "invoice.paid") {
        // Credits are owed for a paid invoice even if it arrives late.
        // But a paid invoice does not resurrect a deleted subscription.
        ent.credits += CREDITS_PER_PAYMENT;
        if (!deletedSubscriptions.has(subscriptionId)) {
          ent.plan = "pro";
          ent.access = "granted";
          ent.status = "active";
        }
      } else if (event.type === "invoice.payment_failed") {
        if (!deletedSubscriptions.has(subscriptionId)) {
          ent.status = "past_due"; // grace: keep plan/access until retries end
        }
      }

      processedEventIds.add(event.id);
      return { status: 200 };
    },
    getEntitlement(customer) {
      return { ...get(customer) };
    },
  };
}
