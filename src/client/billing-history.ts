import type { BillingHistoryDay } from "../shared/types.ts";

export interface UsagePeriod {
  start: string;
  end: string;
  tokens: number | null;
  trackedCreditsMicros: string | null;
  days: number;
  tokenDays: number;
  creditDays: number;
}

/** Calendar arithmetic deliberately avoids local-time parsing and DST-length days. */
export function calendarDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}
function parseDate(value: string): Date {
  const date = new Date(`${value}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) ||
    calendarDate(date) !== value
  ) throw new Error("Invalid calendar date");
  return date;
}
export function shiftDate(value: string, amount: number): string {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + amount);
  return calendarDate(date);
}
export function weekStart(value: string): string {
  const date = parseDate(value);
  return shiftDate(value, -((date.getUTCDay() + 6) % 7));
}
export function periodSummary(
  days: BillingHistoryDay[],
  start: string,
  end: string,
): UsagePeriod {
  parseDate(start);
  parseDate(end);
  const unique = new Map(
    days.filter((day) => day.date >= start && day.date <= end).map((day) => [
      day.date,
      day,
    ]),
  );
  let tokens = 0;
  let tokenDays = 0;
  let credits = 0n;
  let creditDays = 0;
  for (const day of unique.values()) {
    if (day.tokens !== null && Number.isSafeInteger(day.tokens) && day.tokens >= 0) {
      tokens += day.tokens;
      tokenDays++;
    }
    if (day.trackedCreditsMicros !== null && /^\d+$/.test(day.trackedCreditsMicros)) {
      credits += BigInt(day.trackedCreditsMicros);
      creditDays++;
    }
  }
  return {
    start,
    end,
    tokens: tokenDays && Number.isSafeInteger(tokens) ? tokens : null,
    trackedCreditsMicros: creditDays ? String(credits) : null,
    days: Math.max(
      0,
      Math.round((parseDate(end).getTime() - parseDate(start).getTime()) / 86400000) + 1,
    ),
    tokenDays,
    creditDays,
  };
}
export function historyPeriods(
  days: BillingHistoryDay[],
  today: string,
  range: number,
  group: "daily" | "weekly",
): UsagePeriod[] {
  const start = shiftDate(today, -(range - 1));
  const periods: UsagePeriod[] = [];
  for (let date = start; date <= today;) {
    const end = group === "daily" ? date : [shiftDate(weekStart(date), 6), today].sort()[0];
    periods.push(periodSummary(days, date, end));
    date = shiftDate(end, 1);
  }
  return periods;
}
export function formatTokens(value: number | null): string {
  return value === null ? "Not reported" : value.toLocaleString("en");
}
/** BigInt arithmetic preserves micros even above Number.MAX_SAFE_INTEGER. */
export function formatCredits(value: string | null, decimals = 3): string {
  if (value === null || !/^\d+$/.test(value)) return "Not reported";
  const micros = BigInt(value);
  const factor = 10n ** BigInt(6 - decimals);
  const rounded = (micros + factor / 2n) / factor;
  if (micros > 0n && rounded === 0n) return `<${(1 / 10 ** decimals).toFixed(decimals)}`;
  const units = 10n ** BigInt(decimals);
  const fraction = String(rounded % units).padStart(decimals, "0").replace(/0+$/, "");
  return `${(rounded / units).toLocaleString("en")}${fraction ? `.${fraction}` : ""}`;
}
export function dateLabel(date: string, long = false): string {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    ...(long ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  }).format(parseDate(date));
}
export function periodLabel(period: UsagePeriod): string {
  return period.start === period.end
    ? dateLabel(period.start)
    : `${dateLabel(period.start)}–${dateLabel(period.end)}`;
}
