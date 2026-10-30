import assert from "node:assert/strict";
import {
  calendarDate,
  dateLabel,
  formatCredits,
  historyPeriods,
  periodSummary,
  shiftDate,
  weekStart,
} from "../src/client/billing-history.ts";
import type { BillingHistoryDay } from "../src/shared/types.ts";

const day = (
  date: string,
  tokens: number | null,
  trackedCreditsMicros: string | null = null,
): BillingHistoryDay => ({ date, tokens, trackedCreditsMicros });

Deno.test("billing calendar preserves UTC dates through DST, leap days, and month/year boundaries", () => {
  assert.equal(calendarDate(new Date("2026-03-29T23:30:00-07:00")), "2026-03-30");
  assert.equal(shiftDate("2026-03-29", 1), "2026-03-30");
  assert.equal(shiftDate("2026-10-25", 1), "2026-10-26");
  assert.equal(shiftDate("2024-03-01", -1), "2024-02-29");
  assert.equal(shiftDate("2026-01-01", -1), "2025-12-31");
  assert.equal(weekStart("2026-01-01"), "2025-12-29");
  assert.equal(weekStart("2026-01-04"), "2025-12-29");
  assert.equal(weekStart("2026-01-05"), "2026-01-05");
  assert.equal(dateLabel("2026-01-01"), "Jan 1");
  assert.throws(() => shiftDate("2026-02-30", 1), /Invalid calendar date/);
  assert.throws(() => shiftDate("wrong", 1), /Invalid calendar date/);
});

Deno.test("period summaries retain missing values, observed zero, and exact credit micros", () => {
  const rows = [
    day("2026-10-28", 1200, "9007199254740993123"),
    day("2026-10-29", null, null),
    day("2026-10-30", 0, "17"),
    day("2026-10-31", 8000, "9900000000"),
  ];
  const summary = periodSummary(rows, "2026-10-28", "2026-10-30");
  assert.equal(summary.tokens, 1200);
  assert.equal(summary.trackedCreditsMicros, "9007199254740993140");
  assert.equal(summary.days, 3);
  assert.equal(summary.tokenDays, 2);
  assert.equal(summary.creditDays, 2);
  const missing = periodSummary(rows, "2026-10-29", "2026-10-29");
  assert.equal(missing.tokens, null);
  assert.equal(missing.trackedCreditsMicros, null);
  assert.equal(missing.creditDays, 0);
  const zero = periodSummary([day("2026-10-30", 0, "0")], "2026-10-30", "2026-10-30");
  assert.equal(zero.tokens, 0);
  assert.equal(zero.trackedCreditsMicros, "0");
});

Deno.test("daily and weekly views partition the selected range without counting outside dates", () => {
  const rows = [
    day("2025-12-29", 999),
    day("2025-12-30", 1, "1"),
    day("2025-12-31", 2, "2"),
    day("2026-01-01", 3, "3"),
    day("2026-01-02", 4, "4"),
    day("2026-01-03", 5, "5"),
    day("2026-01-04", 6, "6"),
    day("2026-01-05", 7, "7"),
    day("2026-01-06", 999),
  ];
  const daily = historyPeriods(rows, "2026-01-05", 7, "daily");
  const weekly = historyPeriods(rows, "2026-01-05", 7, "weekly");
  assert.equal(daily.length, 7);
  assert.deepEqual(weekly.map((period) => [period.start, period.end, period.days]), [
    ["2025-12-30", "2026-01-04", 6],
    ["2026-01-05", "2026-01-05", 1],
  ]);
  assert.equal(daily.reduce((sum, period) => sum + (period.tokens ?? 0), 0), 28);
  assert.equal(weekly.reduce((sum, period) => sum + (period.tokens ?? 0), 0), 28);
  assert.equal(weekly.reduce((sum, period) => sum + BigInt(period.trackedCreditsMicros!), 0n), 28n);
  assert.equal(historyPeriods([], "2026-10-30", 30, "daily").length, 30);
  assert.equal(historyPeriods([], "2026-10-30", 90, "daily").length, 90);
});

Deno.test("today/week/month totals do not double count snapshots or hide absent data", () => {
  const rows = [day("2026-10-01", 10), day("2026-10-26", 20), day("2026-10-30", 30)];
  assert.equal(periodSummary(rows, "2026-10-30", "2026-10-30").tokens, 30);
  assert.equal(periodSummary(rows, weekStart("2026-10-30"), "2026-10-30").tokens, 50);
  assert.equal(periodSummary(rows, "2026-10-01", "2026-10-30").tokens, 60);
  assert.equal(
    periodSummary([...rows, day("2026-10-30", 40)], "2026-10-30", "2026-10-30").tokens,
    40,
  );
  const empty = periodSummary([], "2026-10-01", "2026-10-30");
  assert.equal(empty.tokens, null);
  assert.equal(empty.trackedCreditsMicros, null);
});

Deno.test("credit display keeps true zero and small amounts distinct from missing amounts", () => {
  assert.equal(formatCredits(null), "Not reported");
  assert.equal(formatCredits("0"), "0");
  assert.equal(formatCredits("1200000"), "1.2");
  assert.equal(formatCredits("1234567"), "1.235");
  assert.equal(formatCredits("1"), "<0.001");
  assert.equal(formatCredits("9007199254740993123", 6), "9,007,199,254,740.993123");
});
