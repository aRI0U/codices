import assert from "node:assert/strict";
import { Bridge, HttpError } from "../src/server/bridge.ts";
import { CodexRpc } from "../src/server/rpc.ts";
import type { BillingSummary } from "../src/shared/types.ts";

class BillingRpc extends CodexRpc {
  calls: { method: string; params: Record<string, unknown> }[] = [];
  workspace = "workspace-a";
  usageRead: () => unknown | Promise<unknown> = () => ({
    summary: { lifetimeTokens: 5000 },
    dailyUsageBuckets: [
      { startDate: "2026-10-28", tokens: 2000 },
      { startDate: "2026-10-29", tokens: 0 },
      { startDate: "2026-10-30", tokens: null },
    ],
  });
  threadList: () => unknown | Promise<unknown> = () => ({ data: [] });
  threadUsageRead: (id: string) => unknown | Promise<unknown> = () => ({ threadUsage: null });
  override start(_binary: string) {
    return Promise.resolve({ userAgent: "billing-fixture" });
  }
  override close() {
    return Promise.resolve();
  }
  override call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    return Promise.resolve().then(() => {
      if (method === "account/read") {
        return {
          account: { type: "chatgpt", email: "fixture@example.invalid", planType: "business" },
          workspaceRouting: { chatgptAccountId: this.workspace, backendOrigin: "fixture.invalid" },
        };
      }
      if (method === "model/list") return { data: [] };
      if (method === "account/usage/read") {
        return typeof params.threadId === "string"
          ? this.threadUsageRead(params.threadId)
          : this.usageRead();
      }
      if (method === "thread/list") return this.threadList();
      if (method === "account/rateLimits/read") {
        return {
          accountId: this.workspace,
          rateLimits: {
            planType: "business",
            individualLimit: {
              used: "125.5",
              limit: "1000",
              remainingPercent: 87.45,
              resetsAt: 2e9,
            },
          },
        };
      }
      throw new Error(`Unexpected billing operation: ${method}`);
    }) as Promise<T>;
  }
}

async function fixture() {
  const directory = await Deno.makeTempDir({ prefix: "codices-billing-integration-" });
  const rpc = new BillingRpc();
  const bridge = new Bridge({
    host: "127.0.0.1",
    port: 4310,
    root: directory,
    home: directory,
    dataDir: directory,
    codexBin: "fixture",
  }, rpc);
  await bridge.initialize();
  return { bridge, rpc, close: () => Deno.remove(directory, { recursive: true }) };
}

Deno.test("billing history preserves native dates, unknown amounts, and workspace routing without inference", async () => {
  const f = await fixture();
  try {
    assert.equal(f.bridge.account?.workspaceRouting?.chatgptAccountId, "workspace-a");
    assert.equal(f.rpc.calls.some((call) => call.method === "account/usage/read"), false);
    const [first, second] = await Promise.all([
      f.bridge.billingHistory(),
      f.bridge.billingHistory(),
    ]);
    assert.strictEqual(first, second);
    assert.strictEqual(await f.bridge.billingHistory(), first);
    assert.equal(first.lifetimeTokens, 5000);
    assert.equal(first.account.spendUnit, "credits");
    assert.equal(first.account.individualLimit?.used, "125.5");
    assert.equal(first.tracking.available, true);
    assert.ok(first.tracking.startedAt);
    assert.deepEqual(first.days, [
      { date: "2026-10-28", tokens: 2000, trackedCreditsMicros: null },
      { date: "2026-10-29", tokens: 0, trackedCreditsMicros: null },
      { date: "2026-10-30", tokens: null, trackedCreditsMicros: null },
    ]);
    assert.equal(f.rpc.calls.filter((call) => call.method === "account/usage/read").length, 1);
    assert.equal(f.rpc.calls.filter((call) => call.method === "account/rateLimits/read").length, 1);
    assert.equal(f.rpc.calls.some((call) => /turn\/|thread\/resume/.test(call.method)), false);
  } finally {
    await f.close();
  }
});

function threadEstimate(
  id: string,
  credits: string | number | null = "100000000",
  usd: string | number | null = "7000000",
  groups: unknown[] = [{ totalTokens: 12000 }, { totalTokens: 3000 }],
) {
  return {
    threadUsage: {
      threadId: id,
      estimatedUsageCreditsMicros: credits,
      estimatedUsageUsdMicros: usd,
      groups,
    },
  };
}

Deno.test("native USD quotes preserve exact micros and safe group totals without exposing chat details", async () => {
  const f = await fixture();
  try {
    f.rpc.threadList = () => ({
      data: [{ id: "recent-chat", name: "private-title-sentinel", cwd: "/private/path-sentinel" }],
    });
    f.rpc.threadUsageRead = (id) =>
      threadEstimate(id, "9007199254740993000000", "630503947831869510000");
    const [first, second] = await Promise.all([
      f.bridge.billingHistory(),
      f.bridge.billingHistory(),
    ]);
    assert.strictEqual(first, second);
    assert.deepEqual(first.usdQuote, {
      creditsMicros: "9007199254740993000000",
      usdMicros: "630503947831869510000",
      totalTokens: 15000,
      updatedAt: first.usdQuote?.updatedAt,
    });
    assert.equal(Number.isFinite(Date.parse(first.usdQuote!.updatedAt)), true);
    const serialized = JSON.stringify(first);
    for (
      const privateField of ["recent-chat", "private-title-sentinel", "/private/path-sentinel"]
    ) {
      assert.equal(serialized.includes(privateField), false);
    }
    const listings = f.rpc.calls.filter((call) => call.method === "thread/list");
    assert.equal(listings.length, 1);
    assert.equal(listings[0].params.limit, 3);
    assert.equal(listings[0].params.useStateDbOnly, true);
    assert.equal(f.rpc.calls.filter((call) => call.params.threadId === "recent-chat").length, 1);
    assert.equal(
      f.rpc.calls.some((call) => /thread\/read|thread\/resume|turn\//.test(call.method)),
      false,
    );
  } finally {
    await f.close();
  }
});

Deno.test("native USD quotes reuse current thread billing snapshots before listing other chats", async () => {
  const f = await fixture();
  try {
    f.rpc.threadUsageRead = (id) => threadEstimate(id);
    f.bridge.managed.add("cached-chat");
    f.rpc.onMessage({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "cached-chat",
        tokenUsage: { total: { totalTokens: 15000 }, last: { totalTokens: 3000 } },
      },
    });
    await f.bridge.usage("cached-chat");
    const result = await f.bridge.billingHistory();
    assert.equal(result.usdQuote?.creditsMicros, "100000000");
    assert.equal(f.rpc.calls.filter((call) => call.method === "thread/list").length, 0);
    assert.equal(f.rpc.calls.filter((call) => call.params.threadId === "cached-chat").length, 1);
  } finally {
    await f.close();
  }
});

Deno.test("native USD quote cache lasts five minutes independently of history refreshes", async () => {
  const f = await fixture();
  const actualNow = Date.now;
  let clock = actualNow();
  try {
    Date.now = () => clock;
    f.rpc.threadList = () => ({ data: [{ id: "recent-chat" }] });
    f.rpc.threadUsageRead = (id) => threadEstimate(id);
    const first = await f.bridge.billingHistory();
    clock += 61000;
    const refreshed = await f.bridge.billingHistory();
    assert.notStrictEqual(refreshed, first);
    assert.deepEqual(refreshed.usdQuote, first.usdQuote);
    assert.equal(f.rpc.calls.filter((call) => call.method === "thread/list").length, 1);
    clock += 5 * 60000;
    await f.bridge.billingHistory();
    assert.equal(f.rpc.calls.filter((call) => call.method === "thread/list").length, 2);
    assert.equal(f.rpc.calls.filter((call) => call.params.threadId === "recent-chat").length, 2);
  } finally {
    Date.now = actualNow;
    await f.close();
  }
});

Deno.test("native quote failures and missing pairs stay optional, bounded, and cached", async () => {
  const f = await fixture();
  const actualNow = Date.now;
  let clock = actualNow();
  try {
    Date.now = () => clock;
    f.rpc.threadList = () => ({
      data: [{ id: "first" }, { id: "second" }, { id: "third" }, { id: "fourth" }],
    });
    f.rpc.threadUsageRead = (id) => {
      if (id === "first") throw new Error("Optional route unavailable");
      return threadEstimate(id, id === "second" ? "0" : "1000000", null);
    };
    const first = await f.bridge.billingHistory();
    assert.equal(first.usdQuote, null);
    assert.equal(first.tokenHistoryAvailable, true);
    assert.equal(first.account.individualLimit?.used, "125.5");
    assert.equal(f.rpc.calls.filter((call) => call.params.threadId).length, 3);
    clock += 61000;
    assert.equal((await f.bridge.billingHistory()).usdQuote, null);
    assert.equal(f.rpc.calls.filter((call) => call.method === "thread/list").length, 1);
    clock += 5 * 60000;
    f.rpc.threadList = () => Promise.reject(new Error("Optional metadata list unavailable"));
    const unavailable = await f.bridge.billingHistory();
    assert.equal(unavailable.usdQuote, null);
    assert.equal(unavailable.lifetimeTokens, 5000);
    assert.equal(unavailable.account.individualLimit?.used, "125.5");
  } finally {
    Date.now = actualNow;
    await f.close();
  }
});

Deno.test("native quote token totals require all groups while zero dollar estimates remain valid", async () => {
  for (
    const groups of [
      [],
      [{ totalTokens: 100 }, { totalTokens: null }],
      [{ totalTokens: 100 }, { totalTokens: -1 }],
      [{ totalTokens: Number.MAX_SAFE_INTEGER }, { totalTokens: 1 }],
      [{ totalTokens: 0 }],
    ]
  ) {
    const f = await fixture();
    try {
      f.rpc.threadList = () => ({ data: [{ id: "recent-chat" }] });
      f.rpc.threadUsageRead = (id) => threadEstimate(id, "1000000", "0", groups);
      const result = await f.bridge.billingHistory();
      assert.equal(result.usdQuote?.creditsMicros, "1000000");
      assert.equal(result.usdQuote?.usdMicros, "0");
      assert.equal(result.usdQuote?.totalTokens, null);
    } finally {
      await f.close();
    }
  }
});

Deno.test("account changes reject pending dollar quotes and never reuse a prior workspace's pair", async () => {
  const f = await fixture();
  let release: (value: unknown) => void = () => {};
  let started: () => void = () => {};
  const waiting = new Promise<void>((resolve) => started = resolve);
  try {
    f.rpc.threadList = () => ({ data: [{ id: "recent-chat" }] });
    f.rpc.threadUsageRead = () => {
      started();
      return new Promise((resolve) => release = resolve);
    };
    const pending = f.bridge.billingHistory();
    const rejected = assert.rejects(
      pending,
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );
    await waiting;
    f.rpc.workspace = "workspace-b";
    const metadataReady = new Promise<void>((resolve) => {
      f.bridge.listeners.add((event) => {
        if (event.type === "notification" && event.method === "account/metadataUpdated") resolve();
      });
    });
    f.rpc.onMessage({ method: "account/updated", params: { authMode: "chatgpt" } });
    await metadataReady;
    release(threadEstimate("recent-chat"));
    await rejected;
    f.rpc.threadUsageRead = (id) => threadEstimate(id, "200000000", "20000000");
    const next = await f.bridge.billingHistory();
    assert.equal(next.account.accountId, "workspace-b");
    assert.equal(next.usdQuote?.creditsMicros, "200000000");
    assert.equal(next.usdQuote?.usdMicros, "20000000");
    assert.equal(f.rpc.calls.filter((call) => call.method === "thread/list").length, 2);
  } finally {
    release({});
    await f.close();
  }
});

Deno.test("reconnecting after runtime exit refreshes native dollar quotes", async () => {
  const f = await fixture();
  try {
    f.rpc.threadList = () => ({ data: [{ id: "recent-chat" }] });
    f.rpc.threadUsageRead = (id) => threadEstimate(id);
    assert.equal((await f.bridge.billingHistory()).usdQuote?.usdMicros, "7000000");
    f.rpc.onExit(new Error("Fixture runtime disconnected"));
    f.rpc.threadUsageRead = (id) => threadEstimate(id, "100000000", "8000000");
    await f.bridge.connect();
    assert.equal((await f.bridge.billingHistory()).usdQuote?.usdMicros, "8000000");
    assert.equal(f.rpc.calls.filter((call) => call.method === "thread/list").length, 2);
  } finally {
    await f.close();
  }
});

Deno.test("unsupported token history does not hide native billing-period spending", async () => {
  const f = await fixture();
  try {
    f.rpc.usageRead = () => Promise.reject(new Error("Optional account history is unavailable"));
    const result = await f.bridge.billingHistory();
    assert.equal(result.tokenHistoryAvailable, false);
    assert.equal(result.lifetimeTokens, null);
    assert.deepEqual(result.days, []);
    assert.equal(result.account.individualLimit?.used, "125.5");
    assert.ok(result.warnings?.length);
  } finally {
    await f.close();
  }
});

Deno.test("account changes reject in-flight history and reload the new workspace", async () => {
  const f = await fixture();
  let release: (value: unknown) => void = () => {};
  let started: () => void = () => {};
  const waiting = new Promise<void>((resolve) => started = resolve);
  try {
    f.rpc.usageRead = () => {
      started();
      return new Promise((resolve) => release = resolve);
    };
    const pending = f.bridge.billingHistory();
    const rejected = assert.rejects(
      pending,
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );
    await waiting;
    f.rpc.workspace = "workspace-b";
    const metadataReady = new Promise<void>((resolve) => {
      f.bridge.listeners.add((event) => {
        if (event.type === "notification" && event.method === "account/metadataUpdated") resolve();
      });
    });
    f.rpc.onMessage({ method: "account/updated", params: { authMode: "chatgpt" } });
    await metadataReady;
    release({ summary: { lifetimeTokens: 999 }, dailyUsageBuckets: [] });
    await rejected;
    f.rpc.usageRead = () => ({ summary: { lifetimeTokens: 10 }, dailyUsageBuckets: [] });
    const next = await f.bridge.billingHistory();
    assert.equal(next.account.accountId, "workspace-b");
    assert.equal(next.lifetimeTokens, 10);
    assert.deepEqual(next.days, []);
    assert.equal(next.tracking.gaps, 0);
  } finally {
    release({});
    await f.close();
  }
});

Deno.test("a rate-limit snapshot cannot be displayed under conflicting workspace metadata", async () => {
  const f = await fixture();
  try {
    f.rpc.workspace = "workspace-b";
    await assert.rejects(
      f.bridge.billingHistory(),
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );
  } finally {
    await f.close();
  }
});

Deno.test("sparse quota events preserve fields and do not starve full credit-counter reads", async () => {
  const f = await fixture();
  try {
    await f.bridge.billing();
    f.rpc.onMessage({
      method: "account/rateLimits/updated",
      params: {
        rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 2e9 } },
      },
    });
    const refreshed: BillingSummary = await f.bridge.billing();
    assert.equal(refreshed.individualLimit?.used, "125.5");
    assert.equal(f.rpc.calls.filter((call) => call.method === "account/rateLimits/read").length, 2);
  } finally {
    await f.close();
  }
});
