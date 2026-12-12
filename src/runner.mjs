// Replay runner: fires synthetic event sequences at a handler and asserts
// the ENTITLEMENT STATE after each checkpoint — not just HTTP 200. Every
// buggy-handler failure in the demo returns 200; that is the point.

function diffExpectation(expect, actual) {
  const mismatches = [];
  for (const [key, expected] of Object.entries(expect)) {
    if (actual?.[key] !== expected) {
      mismatches.push({ key, expected, actual: actual?.[key] });
    }
  }
  return mismatches;
}

const fmtEnt = (ent) =>
  ent ? `plan=${ent.plan} access=${ent.access} credits=${ent.credits} status=${ent.status}` : "(none)";

/**
 * Run scenarios against a target.
 * target: {
 *   label: string,
 *   createSession(): Promise<{ deliver(event), getEntitlement(customer) }>
 * }
 * A fresh session per scenario keeps sequences isolated.
 */
export async function runScenarios(target, scenarioList) {
  const results = [];
  for (const scenario of scenarioList) {
    const session = await target.createSession();
    const failures = [];
    const trace = [];
    for (const [i, step] of scenario.steps.entries()) {
      let httpStatus = null;
      try {
        const res = await session.deliver(structuredClone(step.event));
        httpStatus = res?.status ?? null;
      } catch (err) {
        failures.push({ step: i + 1, event: step.event.type, error: String(err?.message ?? err) });
        trace.push({ step: i + 1, type: step.event.type, label: step.label, httpStatus, error: true });
        continue;
      }
      const actual = await session.getEntitlement(scenario.customer);
      trace.push({ step: i + 1, type: step.event.type, id: step.event.id, label: step.label, httpStatus, entitlement: actual });
      if (step.expect) {
        const mismatches = diffExpectation(step.expect, actual);
        if (mismatches.length) {
          failures.push({ step: i + 1, event: step.event.type, id: step.event.id, label: step.label, mismatches, actual });
        }
      }
    }
    results.push({ scenario, passed: failures.length === 0, failures, trace });
  }
  return results;
}

export function formatReport(label, results) {
  const passed = results.filter((r) => r.passed).length;
  const lines = [
    `Billing Replay · ${label}`,
    `Sequences: ${results.length} · Passed: ${passed} · FAILED: ${results.length - passed}`,
    `Synthetic events only — no production payloads, no real payment calls.`,
    ``,
  ];
  for (const r of results) {
    lines.push(`${r.passed ? "✅ PASS" : "❌ FAIL"} — ${r.scenario.id}`);
    lines.push(`  ${r.scenario.title}`);
    for (const t of r.trace) {
      const label = t.label ? ` (${t.label})` : "";
      lines.push(`  ${t.step}. ${t.type}${label} → HTTP ${t.httpStatus ?? "?"} · ${fmtEnt(t.entitlement)}`);
    }
    for (const f of r.failures) {
      if (f.error) {
        lines.push(`  ⚠️ step ${f.step} ${f.event} threw: ${f.error}`);
      } else {
        for (const m of f.mismatches) {
          lines.push(`  ⚠️ step ${f.step} (${f.event}): expected ${m.key}=${m.expected}, actual ${m.key}=${m.actual}`);
        }
      }
    }
    if (!r.passed) {
      lines.push(`  Leak: ${r.scenario.leak}`);
      lines.push(`  Fix hint: ${r.scenario.fixHint}`);
    }
    lines.push(``);
  }
  return lines.join("\n");
}

// --- Targets ---------------------------------------------------------------

/** In-process handler factory: () => { handle(event), getEntitlement(customer) } */
export function functionTarget(label, createHandler) {
  return {
    label,
    async createSession() {
      const handler = createHandler();
      return {
        deliver: (event) => handler.handle(event),
        getEntitlement: (customer) => handler.getEntitlement(customer),
      };
    },
  };
}

/**
 * Local HTTP endpoint. Your dev server must expose:
 *   POST {target}                      — receives the synthetic event JSON
 *   GET  {entitlementUrl}?customer=ID  — returns { plan, access, credits, status }
 *   POST {resetUrl} (optional)         — clears state between scenarios
 * Localhost only by design; the CLI refuses non-local targets.
 */
export function httpTarget(label, { target, entitlementUrl, resetUrl }) {
  return {
    label,
    async createSession() {
      if (resetUrl) await fetch(resetUrl, { method: "POST" });
      return {
        async deliver(event) {
          const res = await fetch(target, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(event),
          });
          return { status: res.status };
        },
        async getEntitlement(customer) {
          const url = new URL(entitlementUrl);
          url.searchParams.set("customer", customer);
          const res = await fetch(url);
          if (!res.ok) throw new Error(`entitlement read failed: HTTP ${res.status}`);
          return res.json();
        },
      };
    },
  };
}
