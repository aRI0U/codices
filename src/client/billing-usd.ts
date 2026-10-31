const MICROS = 1000000n;

/** Validate a user-supplied rate without choosing a price or using floating-point arithmetic. */
export function parseUsdRate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!/^(?:\d{1,12}(?:\.\d{0,6})?|\.\d{1,6})$/.test(input)) return null;
  const [whole = "", fraction = ""] = input.split(".");
  const canonicalFraction = fraction.replace(/0+$/, "");
  return `${BigInt(whole || "0")}${canonicalFraction ? `.${canonicalFraction}` : ""}`;
}

function rateMicros(value: unknown): bigint | null {
  const rate = parseUsdRate(value);
  if (rate === null) return null;
  const [whole, fraction = ""] = rate.split(".");
  return BigInt(whole) * MICROS + BigInt(fraction.padEnd(6, "0"));
}

function integerMicros(value: unknown, maxDigits = 36): bigint | null {
  return typeof value === "string" && value.length <= maxDigits && /^\d+$/.test(value)
    ? BigInt(value)
    : null;
}

/** Apply the explicit USD-per-credit rate, rounding the result once to the nearest micro. */
export function creditsToUsdMicros(
  creditMicros: string | null,
  dollarsPerCredit: unknown,
): string | null {
  const credits = integerMicros(creditMicros);
  const rate = rateMicros(dollarsPerCredit);
  return credits === null || rate === null
    ? null
    : ((credits * rate + MICROS / 2n) / MICROS).toString();
}

/** Convert aggregate tokens at a blended USD-per-million rate; this is not a model price. */
export function tokensToUsdMicros(
  tokens: number | null,
  dollarsPerMillion: unknown,
): string | null {
  if (tokens === null || !Number.isSafeInteger(tokens) || tokens < 0) return null;
  const rate = rateMicros(dollarsPerMillion);
  return rate === null ? null : ((BigInt(tokens) * rate + MICROS / 2n) / MICROS).toString();
}

export interface CreditUsdQuote {
  creditsMicros: string;
  usdMicros: string;
}

export interface TokenUsdQuote {
  usdMicros: string;
  totalTokens: number | null;
}

/** Use the native account quote as an exact fraction, without rounding an intermediate rate. */
export function creditsToUsdFromQuote(
  creditMicros: string | null,
  quote: CreditUsdQuote | null | undefined,
): string | null {
  const credits = integerMicros(creditMicros);
  const quoteCredits = integerMicros(quote?.creditsMicros);
  const quoteUsd = integerMicros(quote?.usdMicros);
  return credits === null || quoteCredits === null || quoteCredits === 0n || quoteUsd === null
    ? null
    : ((credits * quoteUsd + quoteCredits / 2n) / quoteCredits).toString();
}

/** A native quote's effective token rate is blended across its recorded input/output mix. */
export function tokensToUsdFromQuote(
  tokens: number | null,
  quote: TokenUsdQuote | null | undefined,
): string | null {
  if (tokens === null || !Number.isSafeInteger(tokens) || tokens < 0) return null;
  const quoteTokens = quote?.totalTokens;
  const quoteUsd = integerMicros(quote?.usdMicros);
  if (
    quoteTokens == null || !Number.isSafeInteger(quoteTokens) || quoteTokens <= 0 ||
    quoteUsd === null
  ) return null;
  const denominator = BigInt(quoteTokens);
  return ((BigInt(tokens) * quoteUsd + denominator / 2n) / denominator).toString();
}

/** Preserve large values and distinguish missing, free, and sub-cent usage. */
export function formatUsdMicros(usdMicros: string | null): string {
  const amount = integerMicros(usdMicros, 96);
  if (amount === null) return "Not reported";
  if (amount > 0n && amount < 10000n) return "<$0.01";
  const cents = (amount + 5000n) / 10000n;
  return `$${(cents / 100n).toLocaleString("en")}.${String(cents % 100n).padStart(2, "0")}`;
}
