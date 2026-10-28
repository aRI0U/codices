import type { BillingSummary } from "../shared/types.ts";

export interface RemainingCredits {
  kind: "monthly" | "balance" | "unlimited" | "allowance" | "unknown";
  value: number | null;
  percent: number | null;
  resetsAt: number | null;
  limit: number | null;
  used: number | null;
}
const decimal = (value: string | null | undefined): number | null => {
  if (value == null || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Business/Team spend controls are monthly credits; other workspace units may differ. */
export function remainingCredits(account: BillingSummary | null): RemainingCredits {
  const base: RemainingCredits = {
    kind: "unknown",
    value: null,
    percent: null,
    resetsAt: null,
    limit: null,
    used: null,
  };
  if (!account) return base;
  const personal = account.individualLimit;
  if (personal) {
    const limit = decimal(personal.limit);
    const used = decimal(personal.used);
    const creditPlan = ["business", "team"].includes(account.planType?.toLowerCase() ?? "");
    if (creditPlan && limit !== null && used !== null) {
      return {
        kind: "monthly",
        value: Math.max(0, limit - used),
        percent: personal.remainingPercent,
        resetsAt: personal.resetsAt,
        limit,
        used,
      };
    }
  }
  if (account.credits?.unlimited) return { ...base, kind: "unlimited" };
  const balance = decimal(account.credits?.balance);
  if (balance !== null) return { ...base, kind: "balance", value: balance };
  if (personal) {
    return {
      ...base,
      kind: "allowance",
      percent: personal.remainingPercent,
      resetsAt: personal.resetsAt,
    };
  }
  const windows = [account.primary, account.secondary].filter((window) => window !== null);
  if (windows.length) {
    const limiting = windows.reduce((a, b) => a.usedPercent >= b.usedPercent ? a : b);
    return {
      ...base,
      kind: "allowance",
      percent: Math.max(0, 100 - limiting.usedPercent),
      resetsAt: limiting.resetsAt,
    };
  }
  return base;
}
const formatter = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export function remainingCreditsLabel(remaining: RemainingCredits): string {
  if (remaining.kind === "monthly") {
    return `${formatter.format(remaining.value!)} monthly credits left`;
  }
  if (remaining.kind === "balance") {
    return `${
      new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(remaining.value!)
    } credits left`;
  }
  if (remaining.kind === "unlimited") return "Unlimited credits";
  if (remaining.kind === "allowance") return `${remaining.percent}% allowance left`;
  return "Credits unavailable";
}
