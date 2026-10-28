import assert from "node:assert/strict";
import type { BillingSummary } from "../src/shared/types.ts";
import { remainingCredits, remainingCreditsLabel } from "../src/client/remaining-credits.ts";

const account = (overrides: Partial<BillingSummary> = {}): BillingSummary => ({
  authType: "chatgpt",
  planType: "business",
  available: true,
  primary: null,
  secondary: null,
  credits: null,
  individualLimit: null,
  ordinaryUsageAllowed: null,
  ...overrides,
});
const monthly = { limit: "1000", used: "400", remainingPercent: 60, resetsAt: 1700000000 };

Deno.test("Business monthly credit allowance takes priority over the workspace balance and retains its reset", () => {
  for (const planType of ["business", "team"]) {
    const result = remainingCredits(account({
      planType,
      individualLimit: monthly,
      credits: { hasCredits: true, unlimited: true, balance: "5000" },
    }));
    assert.equal(result.kind, "monthly");
    assert.equal(result.value, 600);
    assert.equal(result.limit, 1000);
    assert.equal(result.used, 400);
    assert.equal(result.percent, 60);
    assert.equal(result.resetsAt, monthly.resetsAt);
    assert.equal(remainingCreditsLabel(result), "600 monthly credits left");
  }
});

Deno.test("unknown or USD plan spend values keep their reported allowance percentage without a credit-unit assumption", () => {
  for (const planType of ["ent26", "enterprise", "future-plan", null]) {
    const result = remainingCredits(account({ planType, individualLimit: monthly }));
    assert.equal(result.kind, "allowance");
    assert.equal(result.value, null);
    assert.equal(result.percent, 60);
    assert.equal(result.resetsAt, monthly.resetsAt);
    assert.equal(remainingCreditsLabel(result), "60% allowance left");
  }
});

Deno.test("missing balances stay unknown while explicit zero and unlimited credits remain meaningful", () => {
  assert.equal(remainingCreditsLabel(remainingCredits(null)), "Credits unavailable");
  assert.equal(
    remainingCreditsLabel(remainingCredits(account({
      credits: { hasCredits: true, unlimited: false, balance: null },
    }))),
    "Credits unavailable",
  );
  assert.equal(
    remainingCreditsLabel(remainingCredits(account({
      credits: { hasCredits: false, unlimited: false, balance: "0" },
    }))),
    "0 credits left",
  );
  assert.equal(
    remainingCreditsLabel(remainingCredits(account({
      credits: { hasCredits: true, unlimited: true, balance: null },
    }))),
    "Unlimited credits",
  );
  assert.equal(
    remainingCreditsLabel(remainingCredits(account({
      credits: { hasCredits: true, unlimited: false, balance: "42.5" },
    }))),
    "42.5 credits left",
  );
});

Deno.test("an exhausted personal allowance clamps remaining credits to zero and malformed units remain unreported", () => {
  const exhausted = remainingCredits(account({
    individualLimit: { ...monthly, used: "1100", remainingPercent: 0 },
  }));
  assert.equal(exhausted.kind, "monthly");
  assert.equal(exhausted.value, 0);
  assert.equal(remainingCreditsLabel(exhausted), "0 monthly credits left");
  const malformed = remainingCredits(account({
    individualLimit: { ...monthly, limit: "unknown" },
  }));
  assert.equal(malformed.kind, "allowance");
  assert.equal(malformed.value, null);
  assert.equal(remainingCreditsLabel(malformed), "60% allowance left");
});

Deno.test("quota-only accounts show the most constrained remaining window and its reset", () => {
  const result = remainingCredits(account({
    primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 1700000000 },
    secondary: { usedPercent: 27, windowDurationMins: 10080, resetsAt: 1700001000 },
  }));
  assert.equal(result.kind, "allowance");
  assert.equal(result.percent, 73);
  assert.equal(result.resetsAt, 1700001000);
  assert.equal(remainingCreditsLabel(result), "73% allowance left");
});
