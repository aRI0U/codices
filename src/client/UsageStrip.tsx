import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronUp, RefreshCw, X } from "lucide-react";
import type {
  BillingSummary,
  RateLimitWindow,
  ServerEvent,
  ThreadBilling,
  ThreadTokenUsage,
  ThreadUsageResponse,
} from "../shared/types.ts";
import { api } from "./api.ts";
import { useAccountUsage } from "./account-usage.ts";
import { remainingCredits, remainingCreditsLabel } from "./remaining-credits.ts";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const number = (value: number | null | undefined) =>
  value == null ? "Not reported" : value.toLocaleString("en");
function micros(value: string | null | undefined): number | null {
  if (value == null || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const amount = Number(value) / 1e6;
  return Number.isFinite(amount) ? amount : null;
}
function estimate(billing: ThreadBilling | null): string | null {
  const usd = micros(billing?.estimatedUsageUsdMicros);
  if (usd !== null) {
    if (usd > 0 && usd < .0001) return "Est. <$0.0001";
    return `Est. ${
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: usd > 0 && usd < .01 ? 4 : 2,
      }).format(usd)
    }`;
  }
  const credits = micros(billing?.estimatedUsageCreditsMicros);
  return credits === null
    ? null
    : `Est. ${credits.toLocaleString("en", { maximumFractionDigits: 2 })} credits`;
}
function accountName(account: BillingSummary | null): string {
  if (!account?.authType) return "Not reported";
  if (/chatgpt/i.test(account.authType)) {
    return `ChatGPT${
      account.planType ? ` ${account.planType[0].toUpperCase()}${account.planType.slice(1)}` : ""
    }`;
  }
  return /apikey/i.test(account.authType) ? "API key" : account.authType;
}
function WindowUsage({ window, label }: { window: RateLimitWindow | null; label: string }) {
  if (!window) return null;
  const minutes = window.windowDurationMins;
  const duration = minutes == null
    ? label
    : minutes >= 1440 && minutes % 1440 === 0
    ? `${minutes / 1440}d`
    : minutes >= 60 && minutes % 60 === 0
    ? `${minutes / 60}h`
    : `${minutes}m`;
  return (
    <div className="quota-window">
      <div>
        <span>{duration} allowance used</span>
        <strong>{window.usedPercent}%</strong>
      </div>
      <progress value={Math.min(100, Math.max(0, window.usedPercent))} max={100} />
      {window.resetsAt != null && (
        <small>Resets {new Date(window.resetsAt * 1000).toLocaleString()}</small>
      )}
    </div>
  );
}

export default function UsageStrip({ id, external }: { id: string; external: boolean }) {
  const [usage, setUsage] = useState<ThreadUsageResponse>({ tokenUsage: null, billing: null });
  const { account, error: accountError, refresh: refreshAccount } = useAccountUsage();
  const [open, setOpen] = useState<"tokens" | "billing" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const liveRevision = useRef(0);
  const container = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const request = useRef<Promise<void> | null>(null);
  const load = useCallback((): Promise<void> => {
    if (request.current) return request.current;
    const revision = liveRevision.current;
    request.current = api<ThreadUsageResponse>(`/threads/${encodeURIComponent(id)}/usage`).then(
      (value) => {
        if (mounted.current) {
          setUsage((old) => ({
            tokenUsage: liveRevision.current === revision ? value.tokenUsage : old.tokenUsage,
            billing: value.billing,
          }));
          setError("");
        }
      },
    ).catch((e) => {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    })
      .finally(() => {
        request.current = null;
      });
    return request.current;
  }, [id]);
  useEffect(() => {
    mounted.current = true;
    load();
    const refresh = setInterval(() => {
      if (!document.hidden) load();
    }, external ? 30000 : 60000);
    let completed: ReturnType<typeof setTimeout> | undefined;
    const event = (message: Event) => {
      const data = (message as CustomEvent<Extract<ServerEvent, { type: "notification" }>>).detail;
      if (data.params.threadId !== id) return;
      if (data.method === "thread/tokenUsage/updated" && data.params.tokenUsage) {
        liveRevision.current++;
        setUsage((old) => ({ ...old, tokenUsage: data.params.tokenUsage as ThreadTokenUsage }));
      } else if (data.method === "turn/completed") {
        clearTimeout(completed);
        completed = setTimeout(() => {
          if (!document.hidden) load();
        }, 600);
      }
    };
    globalThis.addEventListener("codices:usage", event);
    return () => {
      mounted.current = false;
      clearInterval(refresh);
      clearTimeout(completed);
      globalThis.removeEventListener("codices:usage", event);
    };
  }, [id, external, load]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    globalThis.addEventListener("pointerdown", close);
    globalThis.addEventListener("keydown", key);
    return () => {
      globalThis.removeEventListener("pointerdown", close);
      globalThis.removeEventListener("keydown", key);
    };
  }, [open]);
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      await Promise.all([load(), refreshAccount()]);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [load, refreshAccount]);

  const total = usage.tokenUsage?.total;
  const amount = estimate(usage.billing);
  const remaining = remainingCredits(account);
  return (
    <div className="usage-strip" data-testid={`usage-strip-${id}`} ref={container}>
      <button
        type="button"
        className="usage-balance-button"
        data-testid={`remaining-credits-${id}`}
        aria-label={`Billing for ${id}`}
        aria-expanded={open === "billing"}
        title="Remaining account credits and allowance; click for details"
        onClick={() => {
          const next = open === "billing" ? null : "billing";
          setOpen(next);
          if (next) refresh();
        }}
      >
        {account
          ? remainingCreditsLabel(remaining)
          : accountError
          ? "Credits unavailable"
          : "Credits …"}
        <ChevronUp size={10} />
      </button>
      <button
        type="button"
        className="usage-token-button"
        aria-label={`Token usage for ${id}`}
        aria-expanded={open === "tokens"}
        title="Tokens reported by Codex; click for the breakdown"
        onClick={() => setOpen((old) => old === "tokens" ? null : "tokens")}
      >
        {total?.totalTokens == null ? "Tokens —" : `${compact.format(total.totalTokens)} tokens`}
        <ChevronUp size={10} />
      </button>
      {open && (
        <div
          className="usage-popover"
          role="dialog"
          aria-label={open === "tokens" ? "Token usage" : "Billing details"}
          data-testid={`${open === "tokens" ? "usage" : "billing"}-details-${id}`}
        >
          <div className="usage-popover-heading">
            <strong>{open === "tokens" ? "Token usage" : "Usage & billing"}</strong>
            <button
              type="button"
              className="icon-button"
              aria-label="Refresh usage"
              disabled={busy}
              onClick={refresh}
            >
              <RefreshCw size={12} className={busy ? "spin" : ""} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Close usage details"
              onClick={() => setOpen(null)}
            >
              <X size={13} />
            </button>
          </div>
          {open === "tokens"
            ? (
              <>
                <dl className="usage-breakdown">
                  <div>
                    <dt>Total tokens</dt>
                    <dd>{number(total?.totalTokens)}</dd>
                  </div>
                  <div>
                    <dt>Input</dt>
                    <dd>{number(total?.inputTokens)}</dd>
                  </div>
                  <div className="usage-subset">
                    <dt>Cached input</dt>
                    <dd>{number(total?.cachedInputTokens)}</dd>
                  </div>
                  {total?.cacheWriteInputTokens != null && total.cacheWriteInputTokens > 0 && (
                    <div className="usage-subset">
                      <dt>Cache writes</dt>
                      <dd>{number(total.cacheWriteInputTokens)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Output</dt>
                    <dd>{number(total?.outputTokens)}</dd>
                  </div>
                  <div className="usage-subset">
                    <dt>Reasoning output</dt>
                    <dd>{number(total?.reasoningOutputTokens)}</dd>
                  </div>
                  <div>
                    <dt>Last request</dt>
                    <dd>{number(usage.tokenUsage?.last.totalTokens)}</dd>
                  </div>
                  <div>
                    <dt>Context limit</dt>
                    <dd>{number(usage.tokenUsage?.modelContextWindow)}</dd>
                  </div>
                </dl>
                <p className="usage-note">
                  Cached input is part of input; reasoning is part of output. Live counts come from
                  Codex events. Saved chats refresh every 30 seconds, with no model requests.
                </p>
              </>
            )
            : (
              <>
                <div
                  className="remaining-credit-highlight"
                  data-testid={`credit-balance-details-${id}`}
                >
                  <span>
                    {remaining.kind === "monthly"
                      ? "Monthly credits left"
                      : "Remaining credits & allowance"}
                  </span>
                  <strong>
                    {remaining.value !== null
                      ? remaining.value.toLocaleString("en", { maximumFractionDigits: 2 })
                      : remainingCreditsLabel(remaining)}
                  </strong>
                  {remaining.percent !== null && <small>{remaining.percent}% remaining</small>}
                  {remaining.resetsAt !== null && (
                    <small>Resets {new Date(remaining.resetsAt * 1000).toLocaleString()}</small>
                  )}
                </div>
                <dl className="usage-breakdown">
                  {remaining.kind === "monthly" && (
                    <>
                      <div>
                        <dt>Monthly credit limit</dt>
                        <dd>{number(remaining.limit)}</dd>
                      </div>
                      <div>
                        <dt>Monthly credits used</dt>
                        <dd>
                          {remaining.used?.toLocaleString("en", { maximumFractionDigits: 2 })}
                        </dd>
                      </div>
                    </>
                  )}
                  <div>
                    <dt>This chat</dt>
                    <dd>{amount ?? "Cost not reported"}</dd>
                  </div>
                  {micros(usage.billing?.estimatedUsageCreditsMicros) != null && (
                    <div>
                      <dt>Estimated credits</dt>
                      <dd>
                        {micros(usage.billing?.estimatedUsageCreditsMicros)!.toLocaleString("en", {
                          maximumFractionDigits: 4,
                        })}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Account</dt>
                    <dd>{accountName(account)}</dd>
                  </div>
                  {account?.credits && (
                    <div>
                      <dt>Workspace credit balance</dt>
                      <dd>
                        {account.credits.unlimited
                          ? "Unlimited"
                          : account.credits.balance == null
                          ? "Not reported"
                          : account.credits.balance}
                      </dd>
                    </div>
                  )}
                  {account?.individualLimit && (
                    <div>
                      <dt>Spend allowance remaining</dt>
                      <dd>{account.individualLimit.remainingPercent}%</dd>
                    </div>
                  )}
                </dl>
                {account?.ordinaryUsageAllowed === false && (
                  <p className="usage-warning">
                    The account reports that included usage is currently unavailable.
                  </p>
                )}
                <WindowUsage window={account?.primary ?? null} label="Primary" />
                <WindowUsage window={account?.secondary ?? null} label="Secondary" />
                {usage.billing?.groups.length
                  ? (
                    <details className="billing-models">
                      <summary>By model</summary>
                      {usage.billing.groups.map((group, index) => (
                        <div key={index}>
                          <span
                            title={[group.model, group.reasoningEffort, group.speed].filter(Boolean)
                              .join(" · ")}
                          >
                            {group.model ?? "Model not reported"}
                            {group.reasoningEffort ? ` · ${group.reasoningEffort}` : ""}
                          </span>
                          <span>
                            {micros(group.estimatedUsageCreditsMicros) == null
                              ? "—"
                              : `${
                                micros(group.estimatedUsageCreditsMicros)!.toLocaleString("en", {
                                  maximumFractionDigits: 2,
                                })
                              } cr`}
                          </span>
                        </div>
                      ))}
                    </details>
                  )
                  : null}
                <p className="usage-note">
                  Estimates are reported by Codex, not an invoice. Account and cost data are cached
                  for up to a minute; no extra model calls are made.
                </p>
              </>
            )}
          {(error || accountError) && (
            <p className="usage-warning" role="alert">{error || accountError}</p>
          )}
        </div>
      )}
    </div>
  );
}
