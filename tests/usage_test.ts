import assert from "node:assert/strict";
import { Bridge } from "../src/server/bridge.ts";
import { CodexRpc } from "../src/server/rpc.ts";
import type { Config } from "../src/server/config.ts";
import {
  normalizeBilling,
  normalizeThreadBilling,
  normalizeTokenUsage,
  RolloutUsageReader,
  tokenUsageFromRolloutTail,
} from "../src/server/usage.ts";

const totals = (total = 120) => ({
  totalTokens: total,
  inputTokens: total - 20,
  cachedInputTokens: 40,
  cacheWriteInputTokens: 0,
  outputTokens: 20,
  reasoningOutputTokens: 8,
});
const usage = (total = 120) => ({
  total: totals(total),
  last: totals(80),
  modelContextWindow: 200000,
});
const record = (total: number) =>
  JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          total_tokens: total,
          input_tokens: total - 20,
          cached_input_tokens: 40,
          output_tokens: 20,
          reasoning_output_tokens: 8,
        },
        last_token_usage: {
          total_tokens: 80,
          input_tokens: 60,
          cached_input_tokens: 30,
          output_tokens: 20,
          reasoning_output_tokens: 8,
        },
        model_context_window: 200000,
      },
    },
  });

Deno.test("usage snapshots keep cumulative and last-response counts separate without inventing missing fields", () => {
  const parsed = tokenUsageFromRolloutTail(`${record(100)}\n${record(220)}\n`)!;
  assert.equal(parsed.total.totalTokens, 220);
  assert.equal(parsed.last.totalTokens, 80);
  assert.equal(parsed.total.cacheWriteInputTokens, null);
  assert.equal(parsed.modelContextWindow, 200000);
  assert.equal(normalizeTokenUsage({ total: {}, last: {} }), null);
  assert.equal(normalizeTokenUsage({ total: { totalTokens: -1 }, last: totals() }), null);
  assert.deepEqual(normalizeTokenUsage(usage()), usage());
});

Deno.test("rollout parser ignores malformed partial records, unrelated transcripts, and absent snapshots", () => {
  const tail = `truncated json\n${record(120)}\n${
    JSON.stringify({ type: "response_item", payload: { type: "token_count", info: {} } })
  }\n${
    JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: null } })
  }\n{"type":"event_msg","payload":{"type":"token_count"`;
  assert.equal(tokenUsageFromRolloutTail(tail)?.total.totalTokens, 120);
  assert.equal(tokenUsageFromRolloutTail("No token records"), null);
});

Deno.test("bounded rollout reads handle UTF-8 boundaries, cached reads, appended snapshots, and missing files", async () => {
  const dir = await Deno.makeTempDir({ prefix: "codices-usage-" });
  try {
    const path = `${dir}/rollout.jsonl`;
    const reader = new RolloutUsageReader(1024);
    await Deno.writeTextFile(
      path,
      JSON.stringify({ text: "é🎵".repeat(1000) }) + "\n" + record(120) + "\n",
    );
    const initial = await reader.read(path);
    assert.equal(initial?.total.totalTokens, 120);
    assert.strictEqual(await reader.read(path), initial, "unchanged files reuse extracted counts");
    await Deno.writeTextFile(path, record(300) + "\n", { append: true });
    const [a, b] = await Promise.all([reader.read(path), reader.read(path)]);
    assert.equal(a?.total.totalTokens, 300);
    assert.strictEqual(a, b, "concurrent reads coalesce");
    assert.equal(await reader.read(`${dir}/missing`), null);
    assert.equal(await reader.read(dir), null);
    assert.equal(await reader.read(null), null);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("billing preserves actual credits, account limits, and unknown money without inferring a charge", () => {
  const billing = normalizeBilling({
    ordinaryUsageAllowed: null,
    rateLimits: {
      planType: "business",
      primary: null,
      secondary: null,
      credits: { hasCredits: true, unlimited: false, balance: null },
      individualLimit: {
        limit: "1000",
        used: "125.5",
        remainingPercent: 60,
        resetsAt: 1700000000,
      },
    },
  }, { type: "chatgpt", planType: "business" });
  assert.equal(billing.available, true);
  assert.equal(billing.credits?.balance, null);
  assert.equal(billing.individualLimit?.used, "125.5");
  assert.equal(billing.ordinaryUsageAllowed, null);
  assert.equal(billing.primary, null);
  const unknown = normalizeBilling(null, { type: "apiKey" });
  assert.equal(unknown.available, false);
  assert.equal(unknown.planType, null);
  assert.equal(unknown.credits, null);
});

Deno.test("thread estimates come only from matching runtime data and preserve micros precision", () => {
  const result = normalizeThreadBilling({
    threadUsage: {
      threadId: "a",
      estimatedUsageCreditsMicros: "9007199254740993123",
      estimatedUsageUsdMicros: 120000,
      groups: [{
        model: "test-model",
        reasoningEffort: "high",
        speed: "standard",
        estimatedUsageCreditsMicros: 1200000,
        inputTokens: 100,
        cachedInputTokens: 40,
        netNewInputTokens: 60,
        outputTokens: 20,
        totalTokens: 120,
      }],
    },
  }, "a")!;
  assert.equal(result.estimatedUsageCreditsMicros, "9007199254740993123");
  assert.equal(result.estimatedUsageUsdMicros, "120000");
  assert.equal(result.groups[0].model, "test-model");
  assert.equal(
    normalizeThreadBilling({ threadUsage: { threadId: "b", estimatedUsageCreditsMicros: 0 } }, "a"),
    null,
  );
  assert.equal(normalizeThreadBilling({}, "a"), null);
  assert.equal(
    normalizeThreadBilling(
      { threadUsage: { threadId: "a", estimatedUsageCreditsMicros: -1 } },
      "a",
    ),
    null,
  );
});

class FakeRpc extends CodexRpc {
  calls: { method: string; params: Record<string, unknown> }[] = [];
  handler: (method: string, params: Record<string, unknown>) => unknown | Promise<unknown> =
    () => ({});
  override call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    return Promise.resolve().then(() => this.handler(method, params)) as Promise<T>;
  }
}
function bridge(rpc: FakeRpc, directory: string) {
  const config: Config = {
    host: "127.0.0.1",
    port: 4310,
    home: directory,
    dataDir: directory,
    root: directory,
    codexBin: "unused",
  };
  const result = new Bridge(config, rpc);
  result.status = { status: "ready" };
  result.account = { type: "chatgpt", planType: "business" };
  return result;
}

Deno.test("thread usage uses live replacement counts and caches/coalesces per-thread billing reads", async () => {
  const dir = await Deno.makeTempDir({ prefix: "codices-usage-" });
  try {
    const rpc = new FakeRpc();
    rpc.handler = (method, params) =>
      method === "account/usage/read"
        ? {
          threadUsage: {
            threadId: params.threadId,
            estimatedUsageCreditsMicros: 4200000,
            estimatedUsageUsdMicros: null,
            groups: [],
          },
        }
        : {};
    const b = bridge(rpc, dir);
    b.managed.add("a");
    b.managed.add("b");
    rpc.onMessage({
      method: "thread/tokenUsage/updated",
      params: { threadId: "a", tokenUsage: usage(120) },
    });
    rpc.onMessage({
      method: "thread/tokenUsage/updated",
      params: { threadId: "a", tokenUsage: usage(220) },
    });
    rpc.onMessage({
      method: "thread/tokenUsage/updated",
      params: { threadId: "b", tokenUsage: usage(500) },
    });
    const [a, again] = await Promise.all([b.usage("a"), b.usage("a")]);
    assert.equal(a.tokenUsage?.total.totalTokens, 220);
    assert.equal(again.tokenUsage?.total.totalTokens, 220);
    assert.equal((await b.usage("b")).tokenUsage?.total.totalTokens, 500);
    await b.usage("a");
    assert.equal(
      rpc.calls.filter((c) => c.method === "account/usage/read" && c.params.threadId === "a")
        .length,
      1,
    );
    assert.equal(rpc.calls.some((c) => /turn\/start|thread\/resume/.test(c.method)), false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("existing-chat usage reads only its returned rollout path and does not resume history", async () => {
  const dir = await Deno.makeTempDir({ prefix: "codices-usage-" });
  try {
    const path = `${dir}/rollout.jsonl`;
    await Deno.writeTextFile(path, record(700) + "\n");
    const rpc = new FakeRpc();
    rpc.handler = (method) => {
      if (method === "thread/read") return { thread: { path } };
      if (method === "account/usage/read") throw new Error("Unsupported optional method");
      return {};
    };
    const b = bridge(rpc, dir);
    assert.equal((await b.usage("a")).tokenUsage?.total.totalTokens, 700);
    assert.equal((await b.usage("a")).billing, null);
    assert.equal(rpc.calls.filter((c) => c.method === "thread/read").length, 1);
    assert.equal(
      rpc.calls.filter((c) => c.method === "account/usage/read").length,
      1,
      "unavailable billing is cached too",
    );
    assert.deepEqual(rpc.calls[0].params, { threadId: "a", includeTurns: false });
    assert.equal(rpc.calls.some((c) => c.method === "thread/resume"), false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("account usage refreshes coalesce and cache; notification fields do not infer permission", async () => {
  const dir = await Deno.makeTempDir({ prefix: "codices-usage-" });
  try {
    const rpc = new FakeRpc();
    rpc.handler = () => ({
      ordinaryUsageAllowed: false,
      rateLimits: {
        planType: "business",
        primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: 12345 },
      },
    });
    const b = bridge(rpc, dir);
    const [first, second] = await Promise.all([b.billing(), b.billing()]);
    assert.strictEqual(first, second);
    assert.equal(first.primary?.usedPercent, 90);
    assert.equal(first.ordinaryUsageAllowed, false);
    assert.equal(rpc.calls.length, 1);
    rpc.onMessage({
      method: "account/rateLimits/updated",
      params: {
        rateLimits: {
          primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 99999 },
          individualLimit: { limit: "1000", used: "0", remainingPercent: 100, resetsAt: 99999 },
        },
      },
    });
    const next = await b.billing();
    assert.equal(next.primary?.usedPercent, 0);
    assert.equal(
      next.ordinaryUsageAllowed,
      false,
      "lower usage is not proof of permission recovery",
    );
    assert.equal(rpc.calls.length, 1);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
