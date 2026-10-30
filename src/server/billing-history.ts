import { join } from "node:path";
import type {
  BillingHistory,
  BillingHistoryDay,
  BillingSummary,
  Bootstrap,
} from "../shared/types.ts";

type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as ObjectValue
    : null;
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function dateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}
function timestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

/** Missing data is unknown. Duplicate service buckets replace rather than double-count. */
export function normalizeAccountUsage(value: unknown): {
  tokenHistoryAvailable: boolean;
  lifetimeTokens: number | null;
  days: BillingHistoryDay[];
} {
  const data = object(value);
  const buckets = data?.dailyUsageBuckets;
  const byDate = new Map<string, BillingHistoryDay>();
  if (Array.isArray(buckets)) {
    for (const raw of buckets.slice(-10000)) {
      const bucket = object(raw);
      if (!bucket || !dateKey(bucket.startDate)) continue;
      const tokens = count(bucket.tokens);
      byDate.set(bucket.startDate, {
        date: bucket.startDate,
        tokens,
        trackedCreditsMicros: null,
      });
    }
  }
  return {
    tokenHistoryAvailable: Array.isArray(buckets),
    lifetimeTokens: count(object(data?.summary)?.lifetimeTokens),
    days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** Decimal counters round half-up to micros using integers; cumulative deltas do not accumulate drift. */
export function creditMicros(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{1,24}(?:\.\d{1,24})?$/.test(value)) return null;
  const [whole, rawFraction = ""] = value.split(".");
  const fraction = rawFraction.padEnd(6, "0").slice(0, 6);
  const rounding = rawFraction.length > 6 && rawFraction[6] >= "5" ? 1n : 0n;
  return (BigInt(whole) * 1000000n + BigInt(fraction) + rounding).toString();
}

interface Baseline {
  observedAt: string;
  resetsAt: number;
  usedMicros: string;
  highWaterMicros: string;
}
interface AccountLedger {
  startedAt: string;
  lastObservedAt: string;
  gaps: number;
  baseline: Baseline;
  highWaterByPeriod: Record<string, string>;
  days: { date: string; creditsMicros: string }[];
}
interface LedgerData {
  version: 1;
  accounts: Record<string, AccountLedger>;
}
export interface CreditHistorySnapshot {
  tracking: BillingHistory["tracking"];
  days: BillingHistoryDay[];
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INTERVAL_MS = 5 * 60 * 1000;
const MAX_DAYS = 400;
const MAX_ACCOUNTS = 32;
function integerMicros(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,36}$/.test(value);
}
function validAccount(value: unknown): value is AccountLedger {
  const account = object(value);
  const baseline = object(account?.baseline);
  const highWaterByPeriod = object(account?.highWaterByPeriod);
  if (
    !account || !timestamp(account.startedAt) || !timestamp(account.lastObservedAt) ||
    count(account.gaps) === null || !baseline || !timestamp(baseline.observedAt) ||
    count(baseline.resetsAt) === null || !integerMicros(baseline.usedMicros) ||
    !integerMicros(baseline.highWaterMicros) ||
    !highWaterByPeriod || Object.keys(highWaterByPeriod).length > 24 ||
    Object.entries(highWaterByPeriod).some(([period, highWater]) =>
      !/^\d+$/.test(period) || count(Number(period)) === null || !integerMicros(highWater)
    ) ||
    !Array.isArray(account.days) || account.days.length > MAX_DAYS
  ) return false;
  const dates = new Set<string>();
  for (const row of account.days) {
    const day = object(row);
    if (!day || !dateKey(day.date) || !integerMicros(day.creditsMicros) || dates.has(day.date)) {
      return false;
    }
    dates.add(day.date);
  }
  return BigInt(baseline.highWaterMicros as string) >= BigInt(baseline.usedMicros as string) &&
    highWaterByPeriod[String(baseline.resetsAt)] === baseline.highWaterMicros &&
    baseline.observedAt === account.lastObservedAt &&
    account.startedAt <= account.lastObservedAt;
}

/** Stores only account fingerprints, counter baselines and dated deltas, never credentials. */
export class CreditUsageLedger {
  #data: LedgerData = { version: 1, accounts: {} };
  #load: Promise<void> | null = null;
  #writes: Promise<unknown> = Promise.resolve();
  #disabled = false;

  constructor(private directory: string) {}

  async #loadFile() {
    try {
      const path = join(this.directory, "billing-history.json");
      const file = await Deno.open(path, { read: true });
      try {
        const info = await file.stat();
        if (!info.isFile || info.size > MAX_FILE_BYTES) throw new Error("Invalid billing ledger");
        const bytes = new Uint8Array(info.size + 1);
        let used = 0;
        while (used < bytes.length) {
          const read = await file.read(bytes.subarray(used));
          if (read === null) break;
          used += read;
        }
        if (used !== info.size) throw new Error("Billing ledger changed during read");
        const raw = object(JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used)),
        ));
        const accounts = object(raw?.accounts);
        if (
          raw?.version !== 1 || !accounts || Object.keys(accounts).length > MAX_ACCOUNTS ||
          Object.entries(accounts).some(([key, value]) =>
            !/^[a-f0-9]{64}$/.test(key) || !validAccount(value)
          )
        ) throw new Error("Invalid billing ledger");
        this.#data = { version: 1, accounts: accounts as Record<string, AccountLedger> };
      } finally {
        file.close();
      }
    } catch (error) {
      // A corrupt/unreadable store must neither break chats nor overwrite previous evidence.
      if (!(error instanceof Deno.errors.NotFound)) this.#disabled = true;
    }
  }

  async #fingerprint(
    account: Bootstrap["account"],
    summary: BillingSummary,
  ): Promise<string | null> {
    if (!account || typeof account.type !== "string") return null;
    const accountId = summary.accountId;
    const routedId = account.workspaceRouting?.chatgptAccountId;
    if (accountId && routedId && accountId !== routedId) return null;
    const workspaceId = accountId ?? routedId;
    if (typeof workspaceId !== "string" || !workspaceId || workspaceId.length > 300) return null;
    const bytes = new TextEncoder().encode(JSON.stringify([
      account.type,
      account.email ?? null,
      account.planType ?? null,
      workspaceId,
      account.workspaceRouting?.backendOrigin ?? null,
    ]));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  #snapshot(key: string | null, available?: boolean): CreditHistorySnapshot {
    const data = key ? this.#data.accounts[key] : null;
    return {
      tracking: {
        startedAt: data?.startedAt ?? null,
        lastObservedAt: data?.lastObservedAt ?? null,
        gaps: data?.gaps ?? 0,
        available: !this.#disabled && (available ?? !!data),
      },
      days: (data?.days ?? []).map((day) => ({
        date: day.date,
        tokens: null,
        trackedCreditsMicros: day.creditsMicros,
      })),
    };
  }

  async snapshot(
    account: Bootstrap["account"],
    summary: BillingSummary,
  ): Promise<CreditHistorySnapshot> {
    await this.#writes.catch(() => {});
    await (this.#load ??= this.#loadFile());
    const limit = summary.individualLimit;
    return this.#snapshot(
      await this.#fingerprint(account, summary),
      summary.available && this.#usesCredits(account, summary) && limit &&
        creditMicros(limit.used) !== null && count(limit.resetsAt) !== null
        ? undefined
        : false,
    );
  }

  #usesCredits(account: Bootstrap["account"], summary: BillingSummary): boolean {
    return /chatgpt/i.test(account?.type ?? "") &&
      (summary.spendUnit === "credits" ||
        (summary.spendUnit == null && summary.planType === "business"));
  }

  observe(
    account: Bootstrap["account"],
    summary: BillingSummary,
    now = new Date(),
  ): Promise<CreditHistorySnapshot> {
    const task = this.#writes.catch(() => {}).then(() => this.#observe(account, summary, now));
    this.#writes = task;
    return task;
  }

  async #observe(
    account: Bootstrap["account"],
    summary: BillingSummary,
    now: Date,
  ): Promise<CreditHistorySnapshot> {
    await (this.#load ??= this.#loadFile());
    const key = await this.#fingerprint(account, summary);
    const limit = summary.individualLimit;
    const usedMicros = creditMicros(limit?.used);
    if (
      this.#disabled || !key || !summary.available || !limit || usedMicros === null ||
      !this.#usesCredits(account, summary) ||
      count(limit.resetsAt) === null || !Number.isFinite(now.getTime())
    ) return this.#snapshot(key, false);
    const observedAt = now.toISOString();
    const previous = this.#data.accounts[key];
    // Coalesced/cached and out-of-order samples must not move the baseline or duplicate deltas.
    if (previous && observedAt <= previous.lastObservedAt) return this.#snapshot(key);
    const next: AccountLedger = previous ? structuredClone(previous) : {
      startedAt: observedAt,
      lastObservedAt: observedAt,
      gaps: 0,
      baseline: {
        observedAt,
        resetsAt: limit.resetsAt,
        usedMicros,
        highWaterMicros: usedMicros,
      },
      highWaterByPeriod: { [String(limit.resetsAt)]: usedMicros },
      days: [],
    };
    if (previous) {
      const elapsed = now.getTime() - Date.parse(previous.baseline.observedAt);
      const sameDay = observedAt.slice(0, 10) === previous.baseline.observedAt.slice(0, 10);
      const samePeriod = limit.resetsAt === previous.baseline.resetsAt;
      const current = BigInt(usedMicros);
      const highWater = BigInt(previous.highWaterByPeriod[String(limit.resetsAt)] ?? usedMicros);
      const delta = current > highWater ? current - highWater : 0n;
      const nondecreasing = current >= BigInt(previous.baseline.usedMicros);
      if (elapsed <= MAX_INTERVAL_MS && sameDay && samePeriod && nondecreasing) {
        const day = observedAt.slice(0, 10);
        const row = next.days.find((row) => row.date === day);
        if (row) row.creditsMicros = (BigInt(row.creditsMicros) + delta).toString();
        else next.days.push({ date: day, creditsMicros: delta.toString() });
        next.days.sort((a, b) => a.date.localeCompare(b.date));
        next.days = next.days.slice(-MAX_DAYS);
      } else {
        next.gaps++;
      }
      next.lastObservedAt = observedAt;
      next.baseline = {
        observedAt,
        resetsAt: limit.resetsAt,
        usedMicros,
        highWaterMicros: highWater > current ? highWater.toString() : usedMicros,
      };
      next.highWaterByPeriod[String(limit.resetsAt)] = next.baseline.highWaterMicros;
      const periods = Object.keys(next.highWaterByPeriod).sort((a, b) => Number(a) - Number(b));
      for (
        const expired of periods.filter((period) => period !== String(limit.resetsAt))
          .slice(0, Math.max(0, periods.length - 24))
      ) {
        delete next.highWaterByPeriod[expired];
      }
    }
    const accounts = { ...this.#data.accounts, [key]: next };
    const oldest = Object.entries(accounts).sort(([, a], [, b]) =>
      a.lastObservedAt.localeCompare(b.lastObservedAt)
    );
    for (
      const [expired] of oldest.filter(([candidate]) => candidate !== key)
        .slice(0, Math.max(0, oldest.length - MAX_ACCOUNTS))
    ) {
      delete accounts[expired];
    }
    const data: LedgerData = { version: 1, accounts };
    const target = join(this.directory, "billing-history.json");
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      await Deno.mkdir(this.directory, { recursive: true, mode: 0o700 });
      await Deno.writeTextFile(temporary, JSON.stringify(data) + "\n", { mode: 0o600 });
      await Deno.rename(temporary, target);
      this.#data = data;
      return this.#snapshot(key);
    } catch {
      this.#disabled = true;
      return this.#snapshot(key, false);
    } finally {
      try {
        await Deno.remove(temporary);
      } catch { /* renamed or not created */ }
    }
  }
}
