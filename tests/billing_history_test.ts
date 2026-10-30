import assert from "node:assert/strict";
import {
  creditMicros,
  CreditUsageLedger,
  normalizeAccountUsage,
} from "../src/server/billing-history.ts";
import type { BillingSummary, Bootstrap } from "../src/shared/types.ts";

const account: Bootstrap["account"] = {
  type: "chatgpt",
  email: "fixture@example.test",
  planType: "business",
  workspaceRouting: { chatgptAccountId: "workspace-a", backendOrigin: "https://chatgpt.com" },
};
function summary(used = "100.125", resetsAt = 1800000000): BillingSummary {
  return {
    authType: "chatgpt",
    planType: "business",
    accountId: "workspace-a",
    spendUnit: "credits",
    available: true,
    primary: null,
    secondary: null,
    credits: null,
    individualLimit: { used, limit: "1000", remainingPercent: 50, resetsAt },
    ordinaryUsageAllowed: true,
  };
}
const time = (value: string) => new Date(`2026-10-30T${value}:00.000Z`);
async function fixture() {
  const directory = await Deno.makeTempDir({ prefix: "codices-billing-history-" });
  return { directory, ledger: new CreditUsageLedger(directory) };
}

Deno.test("account daily history validates dates and counts, replaces duplicate buckets and keeps gaps unknown", () => {
  const result = normalizeAccountUsage({
    summary: { lifetimeTokens: 9007199254740991 },
    dailyUsageBuckets: [
      { startDate: "2026-10-30", tokens: 120 },
      { startDate: "2026-10-30", tokens: 140 },
      { startDate: "2026-10-29", tokens: 0 },
      { startDate: "2026-02-29", tokens: 10 },
      { startDate: "2026-10-28", tokens: -1 },
      { startDate: "2026-10-27", tokens: 9007199254740992 },
      { startDate: "2026-10-26", tokens: "20" },
      null,
    ],
  });
  assert.equal(result.tokenHistoryAvailable, true);
  assert.equal(result.lifetimeTokens, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(result.days, [
    { date: "2026-10-26", tokens: null, trackedCreditsMicros: null },
    { date: "2026-10-27", tokens: null, trackedCreditsMicros: null },
    { date: "2026-10-28", tokens: null, trackedCreditsMicros: null },
    { date: "2026-10-29", tokens: 0, trackedCreditsMicros: null },
    { date: "2026-10-30", tokens: 140, trackedCreditsMicros: null },
  ]);
  assert.deepEqual(normalizeAccountUsage(null), {
    tokenHistoryAvailable: false,
    lifetimeTokens: null,
    days: [],
  });
  assert.equal(normalizeAccountUsage({ dailyUsageBuckets: [] }).tokenHistoryAvailable, true);
});

Deno.test("decimal credits preserve micros precision, reject unsupported values, and retain true zero", () => {
  assert.equal(creditMicros("9007199254740993.000001"), "9007199254740993000001");
  assert.equal(creditMicros("0.0000010"), "1");
  assert.equal(creditMicros("000.000000"), "0");
  assert.equal(creditMicros("123.45678912345"), "123456789");
  assert.equal(creditMicros("123.45678998765"), "123456790");
  assert.equal(creditMicros("0.000000499999999999999999"), "0");
  assert.equal(creditMicros("0.000000500000000000000000"), "1");
  assert.equal(creditMicros("0.9999995"), "1000000");
  for (const value of ["-1", "1e6", "NaN", "", " 1", null, 5]) {
    assert.equal(creditMicros(value), null);
  }
});

Deno.test("native high-precision decimal counters stay available and cumulative micro rounding telescopes", async () => {
  const { ledger, directory } = await fixture();
  try {
    const first = await ledger.observe(account, summary("10.12345612345"), time("10:00"));
    assert.equal(first.tracking.available, true);
    await ledger.observe(account, summary("10.12345649999"), time("10:01"));
    await ledger.observe(account, summary("10.12345650000"), time("10:02"));
    const final = await ledger.observe(account, summary("10.12345749999"), time("10:03"));
    assert.equal(final.tracking.available, true);
    assert.equal(final.days[0].trackedCreditsMicros, "1");
    const restored = await new CreditUsageLedger(directory).snapshot(
      account,
      summary("10.12345749999"),
    );
    assert.equal(restored.tracking.available, true);
    assert.equal(restored.days[0].trackedCreditsMicros, "1");
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("ledger baselines historical spending and records exact subsequent changes across restart", async () => {
  const { ledger, directory } = await fixture();
  try {
    const initial = await ledger.observe(account, summary(), time("10:00"));
    assert.deepEqual(initial.days, [], "Existing cumulative spend has no dated attribution");
    assert.equal(initial.tracking.startedAt, time("10:00").toISOString());
    assert.equal(initial.tracking.available, true);
    const next = await ledger.observe(account, summary("100.125001"), time("10:01"));
    assert.deepEqual(next.days, [{
      date: "2026-10-30",
      tokens: null,
      trackedCreditsMicros: "1",
    }]);
    const restarted = new CreditUsageLedger(directory);
    const restored = await restarted.snapshot(account, summary());
    assert.deepEqual(restored, next);
    const later = await restarted.observe(account, summary("102.625001"), time("10:02"));
    assert.equal(later.days[0].trackedCreditsMicros, "2500001");
    const json = await Deno.readTextFile(`${directory}/billing-history.json`);
    assert.equal(
      json.includes("fixture@example.test"),
      false,
      "Only hashed account identity is saved",
    );
    assert.equal(json.includes("workspace-a"), false, "Workspace identity is hashed too");
    if (Deno.build.os !== "windows") {
      assert.equal((await Deno.stat(`${directory}/billing-history.json`)).mode! & 0o777, 0o600);
    }
    const files = [];
    for await (const entry of Deno.readDir(directory)) files.push(entry.name);
    assert.deepEqual(files, ["billing-history.json"], "Atomic writes leave no temporary siblings");
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("ledger serializes concurrent samples and ignores duplicate or stale observation timestamps", async () => {
  const { ledger, directory } = await fixture();
  try {
    await ledger.observe(account, summary("9007199254740993.000001"), time("10:00"));
    const samples = [
      ledger.observe(account, summary("9007199254740993.000002"), time("10:01")),
      ledger.observe(account, summary("9007199254740994.000003"), time("10:02")),
    ];
    const snapshot = ledger.snapshot(account, summary());
    await Promise.all(samples);
    assert.equal((await snapshot).days[0].trackedCreditsMicros, "1000002");
    await ledger.observe(account, summary("9999999999999999"), time("10:02"));
    await ledger.observe(account, summary("9999999999999999"), time("09:59"));
    const state = await ledger.snapshot(account, summary());
    assert.equal(state.days[0].trackedCreditsMicros, "1000002");
    assert.equal(state.tracking.lastObservedAt, time("10:02").toISOString());
    assert.equal(state.tracking.gaps, 0);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("counter corrections retain a high-water mark so recovery cannot count credits twice", async () => {
  const { ledger, directory } = await fixture();
  try {
    await ledger.observe(account, summary("100"), time("10:00"));
    await ledger.observe(account, summary("105"), time("10:01"));
    await ledger.observe(account, summary("102"), time("10:02"));
    await ledger.observe(account, summary("104"), time("10:03"));
    const recovered = await ledger.observe(account, summary("106"), time("10:04"));
    assert.equal(recovered.days[0].trackedCreditsMicros, "6000000");
    assert.equal(recovered.tracking.gaps, 1);
    const restarted = new CreditUsageLedger(directory);
    const afterRestart = await restarted.observe(account, summary("107"), time("10:05"));
    assert.equal(afterRestart.days[0].trackedCreditsMicros, "7000000");
    await restarted.observe(account, summary("1", 1900000000), time("10:06"));
    await restarted.observe(account, summary("103"), time("10:07"));
    const revisited = await restarted.observe(account, summary("108"), time("10:08"));
    assert.equal(
      revisited.days[0].trackedCreditsMicros,
      "8000000",
      "Revisiting an old period retains its high-water mark",
    );
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("offline intervals, midnight spans and period resets remain unassigned rather than backdated", async () => {
  const { ledger, directory } = await fixture();
  try {
    await ledger.observe(account, summary("100"), time("10:00"));
    const offline = await ledger.observe(account, summary("110"), time("10:06"));
    assert.deepEqual(offline.days, []);
    assert.equal(offline.tracking.gaps, 1);
    const resumed = await ledger.observe(account, summary("111"), time("10:07"));
    assert.equal(resumed.days[0].trackedCreditsMicros, "1000000");
    const reset = await ledger.observe(account, summary("3", 1900000000), time("10:08"));
    assert.equal(reset.tracking.gaps, 2);
    assert.equal(reset.days[0].trackedCreditsMicros, "1000000");
    const next = await ledger.observe(account, summary("4", 1900000000), time("10:09"));
    assert.equal(next.days[0].trackedCreditsMicros, "2000000");
    await ledger.observe(account, summary("5", 1900000000), time("23:59"));
    const midnight = await ledger.observe(
      account,
      summary("7", 1900000000),
      new Date("2026-10-31T00:00:00.000Z"),
    );
    assert.equal(midnight.tracking.gaps, 4);
    assert.equal(midnight.days.length, 1);
    const nextDay = await ledger.observe(
      account,
      summary("7", 1900000000),
      new Date("2026-10-31T00:01:00.000Z"),
    );
    assert.equal(
      nextDay.days[1].trackedCreditsMicros,
      "0",
      "An observed unchanged counter is a real zero delta",
    );
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("ledger isolates workspace identities and refuses missing or conflicting workspace identifiers", async () => {
  const { ledger, directory } = await fixture();
  try {
    await ledger.observe(account, summary("100"), time("10:00"));
    await ledger.observe(account, summary("101"), time("10:01"));
    const otherAccount = {
      ...account!,
      workspaceRouting: { chatgptAccountId: "workspace-b", backendOrigin: "https://chatgpt.com" },
    };
    const otherSummary = { ...summary("900"), accountId: "workspace-b" };
    assert.deepEqual((await ledger.observe(otherAccount, otherSummary, time("10:02"))).days, []);
    assert.equal(
      (await ledger.snapshot(account, summary())).days[0].trackedCreditsMicros,
      "1000000",
    );
    const conflict = await ledger.observe(account, otherSummary, time("10:03"));
    assert.equal(conflict.tracking.available, false);
    const missingAccount = { type: "chatgpt", email: "fixture@example.test", planType: "business" };
    const missing = await ledger.observe(
      missingAccount,
      { ...summary(), accountId: null },
      time("10:04"),
    );
    assert.equal(missing.tracking.available, false);
    assert.deepEqual(missing.days, []);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("unsupported billing units and invalid samples stay unavailable without changing the valid baseline", async () => {
  const { ledger, directory } = await fixture();
  try {
    await ledger.observe(account, summary("100"), time("10:00"));
    for (
      const invalid of [
        { ...summary(), available: false },
        { ...summary(), individualLimit: null },
        summary("NaN"),
        { ...summary(), planType: "enterprise", spendUnit: null },
        { ...summary(), planType: "enterprise", spendUnit: "usd" as const },
        { ...summary(), spendUnit: "usd" as const },
      ]
    ) {
      const state = await ledger.observe(account, invalid, time("10:01"));
      assert.equal(state.tracking.available, false);
      assert.equal(state.tracking.lastObservedAt, time("10:00").toISOString());
      assert.deepEqual(state.days, []);
      assert.equal((await ledger.snapshot(account, invalid)).tracking.available, false);
    }
    const valid = await ledger.observe(account, summary("101"), time("10:02"));
    assert.equal(valid.days[0].trackedCreditsMicros, "1000000");
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("a failed atomic write disables tracking while retaining previous history", async () => {
  const { ledger, directory } = await fixture();
  try {
    await ledger.observe(account, summary("100"), time("10:00"));
    await ledger.observe(account, summary("101"), time("10:01"));
    const path = `${directory}/billing-history.json`;
    await Deno.remove(path);
    await Deno.mkdir(path);
    const failed = await ledger.observe(account, summary("102"), time("10:02"));
    assert.equal(failed.tracking.available, false);
    assert.equal(failed.days[0].trackedCreditsMicros, "1000000");
    assert.equal(failed.tracking.lastObservedAt, time("10:01").toISOString());
    assert.equal((await ledger.snapshot(account, summary())).tracking.available, false);
    assert.equal((await Deno.stat(path)).isDirectory, true);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("corrupt or unreadable ledgers disable tracking and remain untouched without breaking billing", async () => {
  const { directory } = await fixture();
  try {
    const path = `${directory}/billing-history.json`;
    const original = '{"version":1,"accounts":{"broken":true}}';
    await Deno.writeTextFile(path, original);
    const corrupted = new CreditUsageLedger(directory);
    const result = await corrupted.observe(account, summary(), time("10:00"));
    assert.equal(result.tracking.available, false);
    assert.equal(await Deno.readTextFile(path), original);
    await Deno.remove(path);
    await Deno.mkdir(path);
    const unreadable = new CreditUsageLedger(directory);
    assert.equal(
      (await unreadable.observe(account, summary(), time("10:00"))).tracking.available,
      false,
    );
    assert.equal((await Deno.stat(path)).isDirectory, true);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
