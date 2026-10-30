import type {
  BillingSummary,
  Bootstrap,
  CreditsSnapshot,
  RateLimitWindow,
  SpendControlLimitSnapshot,
  ThreadBilling,
  ThreadBillingGroup,
  ThreadTokenUsage,
  TokenUsageBreakdown,
} from "../shared/types.ts";

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as RecordValue
    : null;
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}
function integerString(value: unknown): string | null {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  const integer = count(value);
  return integer === null ? null : String(integer);
}

function breakdown(value: unknown, snakeCase = false): TokenUsageBreakdown | null {
  const data = record(value);
  if (!data) return null;
  const result = {
    totalTokens: count(data[snakeCase ? "total_tokens" : "totalTokens"]),
    inputTokens: count(data[snakeCase ? "input_tokens" : "inputTokens"]),
    cachedInputTokens: count(data[snakeCase ? "cached_input_tokens" : "cachedInputTokens"]),
    cacheWriteInputTokens: count(
      data[snakeCase ? "cache_write_input_tokens" : "cacheWriteInputTokens"],
    ),
    outputTokens: count(data[snakeCase ? "output_tokens" : "outputTokens"]),
    reasoningOutputTokens: count(
      data[snakeCase ? "reasoning_output_tokens" : "reasoningOutputTokens"],
    ),
  };
  return Object.values(result).some((value) => value !== null) ? result : null;
}

/** Live notifications already contain cumulative totals. Never add repeated snapshots together. */
export function normalizeTokenUsage(value: unknown, snakeCase = false): ThreadTokenUsage | null {
  const data = record(value);
  if (!data) return null;
  const total = breakdown(data[snakeCase ? "total_token_usage" : "total"], snakeCase);
  const last = breakdown(data[snakeCase ? "last_token_usage" : "last"], snakeCase);
  if (!total || !last) return null;
  return {
    total,
    last,
    modelContextWindow: count(data[snakeCase ? "model_context_window" : "modelContextWindow"]),
  };
}

/** Parse only token-count records from a bounded rollout tail; transcript contents are not retained. */
export function tokenUsageFromRolloutTail(tail: string): ThreadTokenUsage | null {
  const lines = tail.split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].includes('"token_count"')) continue;
    try {
      const event = JSON.parse(lines[index]);
      if (event.type !== "event_msg" || event.payload?.type !== "token_count") continue;
      const usage = normalizeTokenUsage(event.payload.info, true);
      if (usage) return usage;
    } catch { /* A truncated or not-yet-flushed line is not a usage snapshot. */ }
  }
  return null;
}

/** File size + mtime checks are cheap; read at most 2 MiB and cache only the extracted counters. */
export class RolloutUsageReader {
  #cache = new Map<string, { size: number; modified: number; usage: ThreadTokenUsage | null }>();
  #pending = new Map<string, Promise<ThreadTokenUsage | null>>();
  constructor(private maxBytes = 2 * 1024 * 1024) {}
  async read(path: string | null | undefined): Promise<ThreadTokenUsage | null> {
    if (!path) return null;
    const pending = this.#pending.get(path);
    if (pending) return await pending;
    const read = this.#read(path).finally(() => this.#pending.delete(path));
    this.#pending.set(path, read);
    return await read;
  }
  async #read(path: string): Promise<ThreadTokenUsage | null> {
    try {
      const info = await Deno.stat(path);
      if (!info.isFile) return null;
      const modified = info.mtime?.getTime() ?? -1;
      const cached = this.#cache.get(path);
      if (cached && cached.size === info.size && cached.modified === modified) return cached.usage;
      const length = Math.min(info.size, this.maxBytes);
      const offset = info.size - length;
      const file = await Deno.open(path, { read: true });
      const bytes = new Uint8Array(length);
      let used = 0;
      try {
        await file.seek(offset, Deno.SeekMode.Start);
        while (used < length) {
          const read = await file.read(bytes.subarray(used));
          if (read === null) break;
          used += read;
        }
      } finally {
        file.close();
      }
      let tail = new TextDecoder().decode(bytes.subarray(0, used));
      // A byte offset may land inside both UTF-8 and a JSON record. Discard that first record.
      if (offset > 0) tail = tail.slice(tail.indexOf("\n") + 1);
      const usage = tokenUsageFromRolloutTail(tail);
      this.#cache.set(path, { size: info.size, modified, usage });
      return usage;
    } catch {
      return null;
    }
  }
}

function rateWindow(value: unknown): RateLimitWindow | null {
  const data = record(value);
  if (!data || finite(data.usedPercent) === null) return null;
  return {
    usedPercent: finite(data.usedPercent)!,
    windowDurationMins: count(data.windowDurationMins),
    resetsAt: count(data.resetsAt),
  };
}
function credits(value: unknown): CreditsSnapshot | null {
  const data = record(value);
  if (!data || bool(data.hasCredits) === null || bool(data.unlimited) === null) return null;
  return {
    hasCredits: data.hasCredits as boolean,
    unlimited: data.unlimited as boolean,
    balance: text(data.balance),
  };
}
function spendLimit(value: unknown): SpendControlLimitSnapshot | null {
  const data = record(value);
  if (
    !data || typeof data.limit !== "string" || typeof data.used !== "string" ||
    finite(data.remainingPercent) === null || count(data.resetsAt) === null
  ) return null;
  return {
    limit: data.limit,
    used: data.used,
    remainingPercent: finite(data.remainingPercent)!,
    resetsAt: count(data.resetsAt)!,
  };
}

export function normalizeBilling(value: unknown, account: Bootstrap["account"]): BillingSummary {
  const result = record(value);
  const limits = record(result?.rateLimits);
  const planType = text(limits?.planType) ?? account?.planType ?? null;
  return {
    authType: account?.type ?? null,
    planType,
    available: limits !== null,
    primary: rateWindow(limits?.primary),
    secondary: rateWindow(limits?.secondary),
    credits: credits(limits?.credits),
    individualLimit: spendLimit(limits?.individualLimit),
    ordinaryUsageAllowed: bool(result?.ordinaryUsageAllowed),
    accountId: text(result?.accountId) ?? account?.workspaceRouting?.chatgptAccountId ?? null,
    spendUnit: planType === "business" ? "credits" : planType === "ent26" ? "usd" : null,
  };
}

export function normalizeThreadBilling(
  value: unknown,
  expectedThreadId: string,
): ThreadBilling | null {
  const data = record(record(value)?.threadUsage);
  if (!data || data.threadId !== expectedThreadId) return null;
  const creditMicros = integerString(data.estimatedUsageCreditsMicros);
  const usdMicros = integerString(data.estimatedUsageUsdMicros);
  if (creditMicros === null && usdMicros === null) return null;
  const groups: ThreadBillingGroup[] = [];
  for (const value of Array.isArray(data.groups) ? data.groups : []) {
    const group = record(value);
    if (!group) continue;
    groups.push({
      model: text(group.model),
      reasoningEffort: text(group.reasoningEffort),
      speed: text(group.speed),
      estimatedUsageCreditsMicros: integerString(group.estimatedUsageCreditsMicros),
      netNewInputTokens: count(group.netNewInputTokens),
      cachedInputTokens: count(group.cachedInputTokens),
      inputTokens: count(group.inputTokens),
      outputTokens: count(group.outputTokens),
      totalTokens: count(group.totalTokens),
    });
  }
  return { estimatedUsageCreditsMicros: creditMicros, estimatedUsageUsdMicros: usdMicros, groups };
}
