import assert from "node:assert/strict";
import {
  creditsToUsdFromQuote,
  creditsToUsdMicros,
  formatUsdMicros,
  parseUsdRate,
  tokensToUsdFromQuote,
  tokensToUsdMicros,
} from "../src/client/billing-usd.ts";

Deno.test("USD rates are explicit bounded decimals with a canonical representation", () => {
  assert.equal(parseUsdRate("0"), "0");
  assert.equal(parseUsdRate(" 000.040000 "), "0.04");
  assert.equal(parseUsdRate(".125"), "0.125");
  assert.equal(parseUsdRate("12."), "12");
  assert.equal(parseUsdRate("999999999999.999999"), "999999999999.999999");
  for (
    const invalid of [
      null,
      undefined,
      0.04,
      "",
      " ",
      ".",
      "-1",
      "+1",
      "1e3",
      "Infinity",
      "NaN",
      "1,000",
      "$0.04",
      "0.0000001",
      "9007199254740992",
      "1".repeat(1000),
    ]
  ) assert.equal(parseUsdRate(invalid), null, `Invalid rate ${String(invalid)}`);
});

Deno.test("credit conversion preserves unknowns and true zero without inventing a default rate", () => {
  assert.equal(creditsToUsdMicros(null, "0.04"), null);
  assert.equal(creditsToUsdMicros("1000000", ""), null);
  assert.equal(creditsToUsdMicros("0", "0.04"), "0");
  assert.equal(creditsToUsdMicros("1000000", "0"), "0");
  assert.equal(creditsToUsdMicros("1250000", "0.04"), "50000");
  assert.equal(creditsToUsdMicros("1000000", "0.000001"), "1");
  for (const invalid of ["-1", "1.5", "1e6", "Infinity", "1".repeat(37)]) {
    assert.equal(creditsToUsdMicros(invalid, "0.04"), null);
  }
});

Deno.test("USD credit micros retain precision above safe integers and round half-up", () => {
  assert.equal(creditsToUsdMicros("9007199254740993123", "0.04"), "360287970189639725");
  assert.equal(creditsToUsdMicros("1", "0.499999"), "0");
  assert.equal(creditsToUsdMicros("1", "0.5"), "1");
  assert.equal(creditsToUsdMicros("1", "1.5"), "2");
  assert.equal(
    creditsToUsdMicros("999999999999999999999999999999999999", "1"),
    "999999999999999999999999999999999999",
  );
});

Deno.test("token conversions use only safe aggregate counts and the supplied blended rate", () => {
  assert.equal(tokensToUsdMicros(null, "2.5"), null);
  assert.equal(tokensToUsdMicros(1000, null), null);
  assert.equal(tokensToUsdMicros(0, "2.5"), "0");
  assert.equal(tokensToUsdMicros(1000, "0"), "0");
  assert.equal(tokensToUsdMicros(1000000, "2.5"), "2500000");
  assert.equal(tokensToUsdMicros(1234567, "2.5"), "3086418");
  assert.equal(tokensToUsdMicros(Number.MAX_SAFE_INTEGER, "2.5"), "22517998136852478");
  for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    assert.equal(tokensToUsdMicros(invalid, "2.5"), null);
  }
});

Deno.test("aggregate conversions round once after summing the source quantities", () => {
  const tokens = [1000, 2000, 3000];
  const sum = tokens.reduce((total, value) => total + value, 0);
  assert.equal(tokensToUsdMicros(sum, "2.5"), "15000");
  assert.equal(creditsToUsdMicros("6000000", "0.04"), "240000");
  assert.equal(tokensToUsdMicros(2, "0.25"), "1");
  assert.equal(tokensToUsdMicros(1, "0.25"), "0");
});

Deno.test("native credit quotes preserve rational rates without a hardcoded conversion", () => {
  const quote = { creditsMicros: "3000000", usdMicros: "2000000" };
  assert.equal(creditsToUsdFromQuote("1000000", quote), "666667");
  assert.equal(creditsToUsdFromQuote("3000000", quote), "2000000");
  assert.equal(creditsToUsdFromQuote("0", quote), "0");
  assert.equal(creditsToUsdFromQuote("1", { creditsMicros: "2", usdMicros: "1" }), "1");
  assert.equal(creditsToUsdFromQuote("1000000", { ...quote, usdMicros: "0" }), "0");
  assert.equal(creditsToUsdFromQuote("1000000", { ...quote, creditsMicros: "0" }), null);
  assert.equal(creditsToUsdFromQuote(null, quote), null);
  assert.equal(creditsToUsdFromQuote("1000000", null), null);
  assert.equal(creditsToUsdFromQuote("1000000", undefined), null);
  assert.equal(creditsToUsdFromQuote("1000000", { ...quote, usdMicros: "-1" }), null);
  assert.equal(creditsToUsdFromQuote("1000000", { ...quote, creditsMicros: "1.5" }), null);
  assert.equal(
    creditsToUsdFromQuote("9007199254740993123", {
      creditsMicros: "9007199254740993123",
      usdMicros: "18014398509481986246",
    }),
    "18014398509481986246",
  );
});

Deno.test("native token quotes are blended estimates with safe positive sample denominators", () => {
  const quote = { totalTokens: 3, usdMicros: "2" };
  assert.equal(tokensToUsdFromQuote(1, quote), "1");
  assert.equal(tokensToUsdFromQuote(3, quote), "2");
  assert.equal(tokensToUsdFromQuote(1000000, quote), "666667");
  assert.equal(tokensToUsdFromQuote(0, quote), "0");
  assert.equal(tokensToUsdFromQuote(1000000, { ...quote, usdMicros: "0" }), "0");
  assert.equal(tokensToUsdFromQuote(null, quote), null);
  assert.equal(tokensToUsdFromQuote(1, null), null);
  assert.equal(tokensToUsdFromQuote(1, undefined), null);
  for (const totalTokens of [null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    assert.equal(tokensToUsdFromQuote(1, { ...quote, totalTokens }), null);
  }
  for (const tokens of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    assert.equal(tokensToUsdFromQuote(tokens, quote), null);
  }
  assert.equal(
    tokensToUsdFromQuote(Number.MAX_SAFE_INTEGER, {
      totalTokens: Number.MAX_SAFE_INTEGER,
      usdMicros: "9007199254740993123",
    }),
    "9007199254740993123",
  );
});

Deno.test("USD display distinguishes missing, zero, sub-cent and rounded large values", () => {
  assert.equal(formatUsdMicros(null), "Not reported");
  assert.equal(formatUsdMicros(""), "Not reported");
  assert.equal(formatUsdMicros("-1"), "Not reported");
  assert.equal(formatUsdMicros("1.2"), "Not reported");
  assert.equal(formatUsdMicros("0"), "$0.00");
  assert.equal(formatUsdMicros("1"), "<$0.01");
  assert.equal(formatUsdMicros("9999"), "<$0.01");
  assert.equal(formatUsdMicros("10000"), "$0.01");
  assert.equal(formatUsdMicros("14999"), "$0.01");
  assert.equal(formatUsdMicros("15000"), "$0.02");
  assert.equal(formatUsdMicros("9999999"), "$10.00");
  assert.equal(formatUsdMicros("9007199254740993123"), "$9,007,199,254,740.99");
});
