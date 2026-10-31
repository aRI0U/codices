import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChartNoAxesColumnIncreasing, RefreshCw, X } from "lucide-react";
import type { BillingHistory as History } from "../shared/types.ts";
import { api, readStorage, writeStorage } from "./api.ts";
import {
  creditsToUsdFromQuote,
  creditsToUsdMicros,
  formatUsdMicros,
  parseUsdRate,
  tokensToUsdFromQuote,
  tokensToUsdMicros,
} from "./billing-usd.ts";
import {
  calendarDate,
  dateLabel,
  formatCredits,
  formatTokens,
  historyPeriods,
  periodLabel,
  periodSummary,
  type UsagePeriod,
  weekStart,
} from "./billing-history.ts";

let cached: History | null = null;
let fetchedAt = 0;
let flight: Promise<History> | null = null;
let accountRevision = 0;
export function invalidateBillingHistory(): void {
  accountRevision++;
  cached = null;
  fetchedAt = 0;
  flight = null;
}
function readHistory(force: boolean): Promise<History> {
  if (!force && cached && Date.now() - fetchedAt < 60000) return Promise.resolve(cached);
  if (flight) return flight;
  const revision = accountRevision;
  const pending = api<History>("/billing/history").then((value) => {
    if (revision !== accountRevision) throw new Error("The account changed. Reopen billing.");
    cached = value;
    fetchedAt = Date.now();
    return value;
  }).finally(() => {
    if (flight === pending) flight = null;
  });
  flight = pending;
  return pending;
}

function reportedAmount(value: string): string {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? amount.toLocaleString("en", { maximumFractionDigits: 3 })
    : "Not reported";
}

type UsdSettings = { basis: "credits" | "tokens"; creditRate: string; tokenRate: string };
function savedUsdSettings(key: string | null): UsdSettings {
  const value = key ? readStorage<Partial<UsdSettings> | null>(key, null) : null;
  return {
    basis: value?.basis === "tokens" ? "tokens" : "credits",
    creditRate: parseUsdRate(value?.creditRate) ?? "",
    tokenRate: parseUsdRate(value?.tokenRate) ?? "",
  };
}
function decimalMicros(value: string): string | null {
  if (!/^\d{1,24}(?:\.\d{1,24})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return (BigInt(whole) * 1000000n + BigInt(fraction.slice(0, 6).padEnd(6, "0")) +
    (fraction.length > 6 && fraction[6] >= "5" ? 1n : 0n)).toString();
}

function Summary(
  { label, period, usd }: { label: string; period: UsagePeriod; usd: string | null },
) {
  return (
    <div
      className="billing-summary"
      data-testid={`billing-summary-${label.toLowerCase().replaceAll(" ", "-")}`}
    >
      <span>{label}</span>
      <strong>{formatTokens(period.tokens)}</strong>
      <small>
        tokens{period.tokenDays > 0 && period.tokenDays < period.days ? " · partial data" : ""}
      </small>
      <div>
        {formatCredits(period.trackedCreditsMicros)} <span>tracked credits</span>
      </div>
      <div
        className="billing-usd-summary"
        data-testid={`billing-usd-${label.toLowerCase().replaceAll(" ", "-")}`}
      >
        {usd === null ? "Not reported" : `Est. ${formatUsdMicros(usd)}`} <span>USD</span>
      </div>
    </div>
  );
}

export default function BillingHistory({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const request = useRef<Promise<void> | null>(null);
  const [history, setHistory] = useState<History | null>(cached);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState(30);
  const [group, setGroup] = useState<"daily" | "weekly">("daily");
  const [metric, setMetric] = useState<"tokens" | "credits" | "usd">("tokens");
  const [usdPreference, setUsdPreference] = useState<
    { key: string | null; value: UsdSettings } | null
  >(null);
  const usdStorageKey = history?.account.accountId
    ? `billing-usd:${history.account.authType}:${history.account.accountId}`
    : null;
  const savedUsd = useMemo(() => savedUsdSettings(usdStorageKey), [usdStorageKey]);
  const usdSettings = usdPreference?.key === usdStorageKey ? usdPreference.value : savedUsd;
  const updateUsd = (patch: Partial<UsdSettings>) => {
    const value = { ...usdSettings, ...patch };
    setUsdPreference({ key: usdStorageKey, value });
    if (usdStorageKey) writeStorage(usdStorageKey, value);
  };
  const [selected, setSelected] = useState<string | null>(null);
  const refresh = useCallback((force = false): Promise<void> => {
    if (request.current) return request.current;
    setBusy(true);
    request.current = readHistory(force).then((value) => {
      if (!mounted.current) return;
      setHistory(value);
      setError("");
    }).catch((cause) => {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => {
      request.current = null;
      if (mounted.current) setBusy(false);
    });
    return request.current;
  }, []);
  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    refresh();
    const interval = setInterval(() => {
      if (!document.hidden) refresh(true);
    }, 60000);
    const visible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      mounted.current = false;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [refresh]);

  const today = calendarDate(new Date());
  const days = history?.days ?? [];
  const periods = historyPeriods(days, today, range, group);
  const quote = history?.usdQuote;
  const creditUsd = (credits: string | null) =>
    usdSettings.creditRate === ""
      ? creditsToUsdFromQuote(credits, quote)
      : creditsToUsdMicros(credits, usdSettings.creditRate);
  const periodUsd = (period: UsagePeriod) =>
    usdSettings.basis === "credits"
      ? creditUsd(period.trackedCreditsMicros)
      : usdSettings.tokenRate === ""
      ? tokensToUsdFromQuote(period.tokens, quote)
      : tokensToUsdMicros(period.tokens, usdSettings.tokenRate);
  const dollars = periods.map(periodUsd);
  const rate = usdSettings.basis === "credits" ? usdSettings.creditRate : usdSettings.tokenRate;
  const nativeRate = usdSettings.basis === "credits"
    ? creditsToUsdFromQuote("1000000", quote)
    : tokensToUsdFromQuote(1000000, quote);
  const rateLabel = usdSettings.basis === "credits" ? "USD per credit" : "USD per 1M tokens";
  const rateValid = rate === "" || parseUsdRate(rate) !== null;
  const values = periods.map((period) =>
    BigInt(
      (metric === "tokens"
        ? period.tokens
        : metric === "credits"
        ? period.trackedCreditsMicros
        : periodUsd(period)) ?? "0",
    )
  );
  const max = values.reduce((largest, value) => value > largest ? value : largest, 0n);
  const selection = periods.find((period) => period.start === selected);
  const limit = history?.account.individualLimit;
  const credits = history?.account.credits;
  const latest = history?.tracking.lastObservedAt;
  const spendUnit = history?.account.spendUnit ??
    (history?.account.planType === "business" ? "credits" : null);
  const amountLabel = spendUnit === "usd"
    ? "USD"
    : spendUnit === "credits"
    ? "credits"
    : "spend units";
  return (
    <dialog
      ref={dialog}
      className="billing-history-dialog"
      data-testid="billing-history"
      aria-labelledby="billing-history-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const bounds = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom
          ) onClose();
        }
      }}
    >
      <div className="billing-history-heading">
        <div>
          <ChartNoAxesColumnIncreasing size={17} />
          <h2 id="billing-history-title">Usage & billing</h2>
        </div>
        <div>
          <button
            type="button"
            className="icon-button"
            aria-label="Refresh billing history"
            disabled={busy}
            onClick={() => refresh(true)}
          >
            <RefreshCw size={15} className={busy ? "spin" : ""} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Close billing history"
            autoFocus
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>
      </div>
      <p className="billing-history-intro">
        Account-wide token activity and recorded credit usage.
      </p>
      {error && (
        <div className="billing-history-error" role="alert">
          Couldn’t refresh billing history. {error}{" "}
          <button
            type="button"
            className="text-button"
            onClick={() => refresh(true)}
            disabled={busy}
          >
            Retry
          </button>
        </div>
      )}
      {!history && !error && (
        <p className="billing-history-empty" role="status">Loading billing history…</p>
      )}
      {history && (
        <>
          <div className="billing-account" data-testid="billing-account-spending">
            <div>
              <span>
                {spendUnit === "credits"
                  ? "Credits used this billing period"
                  : "Current billing period"}
              </span>
              <strong title={limit?.used}>
                {limit ? `${reportedAmount(limit.used)} ${amountLabel} used` : "Spend not reported"}
              </strong>
              {limit && (
                <small>
                  of {reportedAmount(limit.limit)} {amountLabel} · resets{" "}
                  {new Date(limit.resetsAt * 1000).toLocaleDateString()}
                </small>
              )}
              {limit && spendUnit === "credits" && (
                <small data-testid="billing-period-usd">
                  {creditUsd(decimalMicros(limit.used)) === null
                    ? "USD estimate not reported"
                    : `Est. ${formatUsdMicros(creditUsd(decimalMicros(limit.used)))}`}
                </small>
              )}
            </div>
            <div>
              <span>Remaining</span>
              <strong>
                {limit
                  ? `${limit.remainingPercent.toLocaleString("en", { maximumFractionDigits: 1 })}%`
                  : credits?.unlimited
                  ? "Unlimited"
                  : credits?.balance ?? "Not reported"}
              </strong>
              <small>
                {limit
                  ? "of your billing-period limit"
                  : credits?.balance != null
                  ? "credits reported by Codex"
                  : "Balance reported when available"}
              </small>
            </div>
            <div>
              <span>All-time tokens</span>
              <strong>{formatTokens(history.lifetimeTokens)}</strong>
              <small>
                {history.account.planType
                  ? `ChatGPT ${history.account.planType[0].toUpperCase()}${
                    history.account.planType.slice(1)
                  }`
                  : "Reported by Codex"}
              </small>
            </div>
          </div>
          <div className="billing-summaries">
            <Summary
              label="Today"
              period={periodSummary(days, today, today)}
              usd={periodUsd(periodSummary(days, today, today))}
            />
            <Summary
              label="This week"
              period={periodSummary(days, weekStart(today), today)}
              usd={periodUsd(periodSummary(days, weekStart(today), today))}
            />
            <Summary
              label="This month"
              period={periodSummary(days, `${today.slice(0, 7)}-01`, today)}
              usd={periodUsd(periodSummary(days, `${today.slice(0, 7)}-01`, today))}
            />
          </div>
          <div className="billing-usd-conversion">
            <label>
              Dollar estimate from{" "}
              <select
                data-testid="billing-usd-conversion"
                aria-label="Dollar conversion basis"
                value={usdSettings.basis}
                onChange={(event) =>
                  updateUsd({ basis: event.target.value as UsdSettings["basis"] })}
              >
                <option value="credits">Tracked credits</option>
                <option value="tokens">Token usage (approximate)</option>
              </select>
            </label>
            <details data-testid="billing-usd-rate-settings">
              <summary>Conversion rate</summary>
              <div className="billing-usd-rate-fields">
                <label>
                  {rateLabel}
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="billing-usd-rate"
                    aria-label={rateLabel}
                    aria-invalid={!rateValid}
                    value={rate}
                    placeholder={nativeRate === null ? "Enter rate" : formatCredits(nativeRate, 6)}
                    onChange={(event) =>
                      updateUsd(
                        usdSettings.basis === "credits"
                          ? { creditRate: event.target.value }
                          : { tokenRate: event.target.value },
                      )}
                  />
                </label>
                <button
                  type="button"
                  className="text-button"
                  data-testid="billing-usd-auto"
                  onClick={() =>
                    updateUsd(
                      usdSettings.basis === "credits" ? { creditRate: "" } : { tokenRate: "" },
                    )}
                >
                  Use Codex pricing
                </button>
              </div>
              <small>
                Leave blank to use Codex’s estimate. Overrides are saved for this account in this
                browser.
              </small>
              {!rateValid && (
                <small role="status">Enter a nonnegative rate with up to six decimal places.</small>
              )}
            </details>
          </div>
          <p className="billing-usd-source" data-testid="billing-usd-source">
            {rate === "" && nativeRate === null
              ? "A dollar conversion is not available yet. You can enter your rate under Conversion rate."
              : `Using ${rate === "" ? "Codex-derived" : "your saved"} $${
                rate === "" ? formatCredits(nativeRate, 6) : (parseUsdRate(rate) ?? "—")
              } ${usdSettings.basis === "credits" ? "per credit" : "per 1M tokens"}.`}{" "}
            {usdSettings.basis === "tokens"
              ? "Token estimates use a blended rate from a recent chat unless overridden; historical model and cache mix may differ."
              : "Dollar values cover recorded credit usage; earlier unrecorded days remain unknown."}
            {" "}
            Estimates are not an invoice.
          </p>
          <div className="billing-history-controls">
            <label>
              Show{" "}
              <select
                data-testid="billing-history-metric"
                aria-label="Usage chart metric"
                value={metric}
                onChange={(event) => setMetric(event.target.value as "tokens" | "credits" | "usd")}
              >
                <option value="tokens">Tokens</option>
                <option value="credits">Tracked credits</option>
                <option value="usd">Estimated USD</option>
              </select>
            </label>
            <div>
              <select
                data-testid="billing-history-period"
                aria-label="Billing history period"
                value={range}
                onChange={(event) => {
                  setRange(Number(event.target.value));
                  setSelected(null);
                }}
              >
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
              </select>
              <select
                data-testid="billing-history-group"
                aria-label="Billing history grouping"
                value={group}
                onChange={(event) => {
                  setGroup(event.target.value as "daily" | "weekly");
                  setSelected(null);
                }}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </div>
          </div>
          <div
            className="billing-chart"
            role="group"
            aria-label={`${group === "daily" ? "Daily" : "Weekly"} ${
              metric === "tokens"
                ? "token"
                : metric === "credits"
                ? "tracked credit"
                : "estimated USD"
            } usage chart`}
          >
            {periods.map((period, index) => {
              const value = metric === "tokens"
                ? period.tokens
                : metric === "credits"
                ? period.trackedCreditsMicros
                : dollars[index];
              const formatted = metric === "tokens"
                ? formatTokens(period.tokens)
                : metric === "credits"
                ? formatCredits(period.trackedCreditsMicros)
                : formatUsdMicros(dollars[index]);
              return (
                <button
                  type="button"
                  key={period.start}
                  className={`billing-chart-column ${selected === period.start ? "selected" : ""} ${
                    value === null ? "unreported" : ""
                  }`}
                  style={{
                    "--bar-height": `${max ? Number(values[index] * 10000n / max) / 100 : 0}%`,
                  } as CSSProperties}
                  title={`${periodLabel(period)}: ${formatted} ${
                    metric === "tokens"
                      ? "tokens"
                      : metric === "credits"
                      ? "tracked credits"
                      : "estimated USD"
                  }`}
                  aria-label={`${periodLabel(period)}: ${formatted} ${
                    metric === "tokens"
                      ? "tokens"
                      : metric === "credits"
                      ? "tracked credits"
                      : "estimated USD"
                  }`}
                  aria-pressed={selected === period.start}
                  onClick={() => setSelected((old) => old === period.start ? null : period.start)}
                >
                  <span />
                </button>
              );
            })}
          </div>
          <div className="billing-chart-caption">
            <span>{dateLabel(periods[0].start)}</span>
            <span>
              {selection
                ? `${periodLabel(selection)} · ${
                  metric === "tokens"
                    ? `${formatTokens(selection.tokens)} tokens`
                    : metric === "credits"
                    ? `${formatCredits(selection.trackedCreditsMicros)} tracked credits`
                    : `${formatUsdMicros(periodUsd(selection))} estimated USD`
                }`
                : max === 0n
                ? "No reported usage in this view"
                : "Select a bar for details"}
            </span>
            <span>{dateLabel(today)}</span>
          </div>
          <div className="billing-history-table-wrap">
            <table className="billing-history-table">
              <thead>
                <tr>
                  <th scope="col">{group === "daily" ? "Day" : "Week (Mon–Sun)"}</th>
                  <th scope="col">Tokens</th>
                  <th scope="col">Tracked credits</th>
                  <th scope="col">Est. USD</th>
                </tr>
              </thead>
              <tbody>
                {[...periods].reverse().map((period) => (
                  <tr
                    key={period.start}
                    data-testid="billing-history-row"
                    data-date={period.start}
                    className={selected === period.start ? "selected" : ""}
                  >
                    <th scope="row">
                      {periodLabel(period)}
                      {period.days > 1 && <small>{period.days} days</small>}
                    </th>
                    <td>
                      {formatTokens(period.tokens)}
                      {period.tokenDays > 0 && period.tokenDays < period.days && (
                        <small>Partial data</small>
                      )}
                    </td>
                    <td>
                      {formatCredits(period.trackedCreditsMicros)}
                      {period.creditDays > 0 && period.creditDays < period.days && (
                        <small>{period.creditDays} of {period.days} days recorded</small>
                      )}
                    </td>
                    <td data-testid="billing-usd-value">
                      {formatUsdMicros(periodUsd(period))}
                      {(usdSettings.basis === "credits" ? period.creditDays : period.tokenDays) >
                          0 &&
                        (usdSettings.basis === "credits" ? period.creditDays : period.tokenDays) <
                          period.days &&
                        <small>Partial data</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="billing-history-note">
            {!history.tokenHistoryAvailable && <>Codex hasn’t returned daily token history.{" "}</>}
            {history.tracking.startedAt
              ? (
                <>
                  Credit tracking started{" "}
                  {dateLabel(history.tracking.startedAt.slice(0, 10), true)}.{" "}
                </>
              )
              : (
                <>
                  Daily credit tracking begins when Codex reports an account spending counter.{" "}
                </>
              )}
            Recorded credit changes are grouped by observation date in UTC and may lag activity or
            omit time Codices was closed. USD estimates use native Codex pricing or your saved rate.
            Token-based conversions are approximate because historical model and cache mix is
            unknown.
            {history.tracking.gaps > 0 && (
              <>
                {" "}
                {history.tracking.gaps} tracking{" "}
                {history.tracking.gaps === 1 ? "gap or counter reset" : "gaps or counter resets"}
                {" "}
                couldn’t be assigned to a day.
              </>
            )}
          </p>
          {history.warnings?.map((warning) => (
            <p className="billing-history-warning" role="status" key={warning}>{warning}</p>
          ))}
          <div className="billing-history-footnote">
            <span>
              Token dates come from Codex; recorded credit changes use UTC. Weeks start Monday.
            </span>
            <span>
              {latest
                ? `Credits checked ${
                  new Date(latest).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                }`
                : `Updated ${
                  new Date(history.fetchedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                }`} · refreshes every minute
            </span>
          </div>
        </>
      )}
    </dialog>
  );
}
