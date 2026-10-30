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
      if (method === "account/usage/read") return this.usageRead();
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
