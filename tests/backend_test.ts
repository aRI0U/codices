import assert from "node:assert/strict";
import { join } from "node:path";
import { Bridge, buildRequestResponse, HttpError } from "../src/server/bridge.ts";
import type { Config } from "../src/server/config.ts";
import { CodexRpc, RpcError, type RpcMessage } from "../src/server/rpc.ts";
import { ProfileStore } from "../src/server/store.ts";
import type {
  ChatProfile,
  Model,
  PendingRequest,
  ServerEvent,
  Thread,
} from "../src/shared/types.ts";

type Call = { method: string; params: Record<string, unknown> };

class FakeRpc extends CodexRpc {
  calls: Call[] = [];
  sent: RpcMessage[] = [];
  starts = 0;
  handler: (call: Call) => unknown | Promise<unknown> = () => ({});
  sendError: Error | null = null;

  override start(_binary: string) {
    this.starts++;
    return Promise.resolve({ userAgent: "test-runtime" });
  }

  override call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const call = { method, params };
    this.calls.push(call);
    return Promise.resolve().then(() => this.handler(call)) as Promise<T>;
  }

  override async send(message: RpcMessage): Promise<void> {
    if (this.sendError) throw this.sendError;
    this.sent.push(message);
    await Promise.resolve();
  }
}

const models: Model[] = [
  {
    id: "deep",
    model: "deep-model",
    displayName: "Deep model",
    description: "Fixture model with deep reasoning",
    isDefault: true,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: [
      { reasoningEffort: "high", description: "High" },
      { reasoningEffort: "ultra", description: "Ultra" },
    ],
  },
  {
    id: "quick",
    model: "quick-model",
    displayName: "Quick model",
    description: "Fixture model with lighter reasoning",
    isDefault: false,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "Low" },
      { reasoningEffort: "medium", description: "Medium" },
    ],
  },
];

function thread(id = "thread-a"): Thread {
  return {
    id,
    name: `Chat ${id}`,
    preview: "Existing user message",
    cwd: "/workspace/project",
    createdAt: 1,
    updatedAt: 2,
    status: { type: "notLoaded" },
    turns: [{
      id: "old-turn",
      status: "completed",
      items: [{ id: "old-message", type: "agentMessage", text: "Existing reply" }],
    }],
  };
}

function activeThread(id = "thread-a"): Thread {
  const active = thread(id);
  active.status = { type: "active" };
  active.turns.push({ id: "active-turn", status: "inProgress", items: [] });
  return active;
}

function pending(
  method: string,
  params: Record<string, unknown> = {},
): PendingRequest {
  return {
    id: "pending-a",
    rpcId: "rpc-a",
    threadId: "thread-a",
    method,
    params,
    createdAt: 1,
  };
}

async function fixture() {
  const directory = await Deno.makeTempDir({ prefix: "codices-backend-test-" });
  const config: Config = {
    host: "127.0.0.1",
    port: 4310,
    home: directory,
    dataDir: directory,
    root: directory,
    codexBin: "/unused-codex-binary",
  };
  const rpc = new FakeRpc();
  const bridge = new Bridge(config, rpc);
  bridge.status = { status: "ready" };
  bridge.models = models;
  await bridge.store.load();
  rpc.handler = ({ method, params }) => {
    if (method === "thread/read") return { thread: thread(String(params.threadId)) };
    if (method === "turn/start") {
      return { turn: { id: "new-turn", status: "inProgress", items: [] } };
    }
    return {};
  };
  return {
    bridge,
    rpc,
    directory,
    cleanup: () => Deno.remove(directory, { recursive: true }),
  };
}

function isHttpError(status: number, code?: string) {
  return (error: unknown) =>
    error instanceof HttpError && error.status === status &&
    (code === undefined || error.code === code);
}

Deno.test("reconnect waits for a successful profile load before starting Codex", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-backend-test-" });
  const path = join(directory, "profiles.json");
  const rpc = new FakeRpc();
  rpc.handler = ({ method }) => method === "model/list" ? { data: models } : { account: null };
  const bridge = new Bridge({
    host: "127.0.0.1",
    port: 4310,
    home: directory,
    dataDir: directory,
    root: directory,
    codexBin: "/unused-codex-binary",
  }, rpc);
  try {
    const corrupt = "{invalid JSON";
    await Deno.writeTextFile(path, corrupt);
    await bridge.initialize();
    assert.equal(bridge.bootstrap().connection.status, "error");
    await bridge.connect();
    assert.equal(bridge.bootstrap().connection.status, "error");
    assert.equal(rpc.starts, 0);
    assert.equal(await Deno.readTextFile(path), corrupt);

    const profile = { model: null, effort: null, approvalMode: "read-only" };
    await Deno.writeTextFile(
      path,
      JSON.stringify({ version: 1, profiles: { "thread-a": profile } }),
    );
    await bridge.connect();
    assert.equal(bridge.bootstrap().connection.status, "ready");
    assert.equal(rpc.starts, 1);
    assert.deepEqual(bridge.store.get("thread-a"), profile);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("profile validation uses the selected model's reasoning levels", async () => {
  const f = await fixture();
  try {
    const previous: ChatProfile = { model: "deep-model", effort: "high" };
    assert.deepEqual(f.bridge.validateProfile({ effort: "ultra" }, previous), {
      model: "deep-model",
      effort: "ultra",
    });
    assert.deepEqual(
      f.bridge.validateProfile({ model: "quick-model", effort: "medium" }, previous),
      { model: "quick-model", effort: "medium" },
    );
    assert.throws(
      () => f.bridge.validateProfile({ model: "quick-model", effort: "ultra" }, previous),
      isHttpError(400),
    );
    assert.throws(
      () => f.bridge.validateProfile({ effort: "invented" }, previous),
      isHttpError(400),
    );
    assert.throws(() => f.bridge.validateProfile({ model: " " }, previous), isHttpError(400));
    assert.throws(() => f.bridge.validateProfile({ model: 42 }, previous), isHttpError(400));
    assert.deepEqual(f.bridge.validateProfile({}, previous), previous);
    assert.deepEqual(f.bridge.validateProfile({ model: null, effort: null }, previous), {
      model: "deep-model",
      effort: "high",
    });
    assert.deepEqual(previous, { model: "deep-model", effort: "high" });
    assert.equal(f.rpc.calls.length, 0);
  } finally {
    await f.cleanup();
  }
});

Deno.test("resetting to defaults replaces prior thread settings with explicit catalog values", async () => {
  const f = await fixture();
  try {
    await f.bridge.store.set("thread-a", { model: "quick-model", effort: "medium" });
    await f.bridge.setProfile("thread-a", { model: null, effort: null });
    assert.deepEqual(f.bridge.store.get("thread-a"), { model: "deep-model", effort: "high" });
    await f.bridge.turn("thread-a", {
      text: "Use the selected defaults",
      model: null,
      effort: null,
    });
    const start = f.rpc.calls.find((call) => call.method === "turn/start");
    assert.equal(start?.params.model, "deep-model");
    assert.equal(start?.params.effort, "high");
    await f.bridge.setProfile("thread-a", { model: "quick-model", effort: null });
    assert.deepEqual(f.bridge.store.get("thread-a"), { model: "quick-model", effort: "medium" });
    const reloaded = new ProfileStore(f.directory);
    await reloaded.load();
    assert.deepEqual(reloaded.get("thread-a"), { model: "quick-model", effort: "medium" });
  } finally {
    await f.cleanup();
  }
});

Deno.test("editing a fresh chat profile never asks the runtime to list turns", async () => {
  const f = await fixture();
  try {
    const fresh = { ...thread(), preview: "", status: { type: "idle" }, turns: [] };
    f.rpc.handler = ({ method, params }) => {
      assert.equal(method, "thread/read");
      if (params.includeTurns) throw new Error("list_turns is not supported yet");
      return { thread: fresh };
    };
    await f.bridge.store.set("thread-a", { model: "deep-model", effort: "high" });
    const result = await f.bridge.setProfile("thread-a", { effort: "ultra" });
    assert.deepEqual(result.profile, { model: "deep-model", effort: "ultra" });
    assert.deepEqual(f.rpc.calls, [{
      method: "thread/read",
      params: { threadId: "thread-a", includeTurns: false },
    }]);
    const reloaded = new ProfileStore(f.directory);
    await reloaded.load();
    assert.deepEqual(reloaded.get("thread-a"), result.profile);
    assert.equal(f.bridge.managed.size, 0, "Changing settings does not acquire writer ownership");
  } finally {
    await f.cleanup();
  }
});

Deno.test("new chats retain the requested thinking level when startup reports its own default", async () => {
  const f = await fixture();
  try {
    const fresh = { ...thread("fresh-chat"), preview: "", status: { type: "idle" }, turns: [] };
    f.rpc.handler = ({ method }) => {
      assert.equal(method, "thread/start");
      return { thread: fresh, model: "deep-model", reasoningEffort: "high" };
    };
    const created = await f.bridge.create({
      cwd: f.directory,
      model: "deep-model",
      effort: "ultra",
    });
    assert.deepEqual(created.profile, {
      model: "deep-model",
      effort: "ultra",
      approvalMode: "auto",
    });
    assert.deepEqual(f.bridge.store.get("fresh-chat"), created.profile);
    assert.equal(f.bridge.managed.has("fresh-chat"), true);
    const reloaded = new ProfileStore(f.directory);
    await reloaded.load();
    assert.deepEqual(reloaded.get("fresh-chat"), created.profile);
  } finally {
    await f.cleanup();
  }
});

Deno.test("first messages use the saved thinking level without listing empty history", async () => {
  const f = await fixture();
  try {
    const fresh = { ...thread(), preview: "", status: { type: "idle" }, turns: [] };
    f.rpc.handler = ({ method, params }) => {
      if (method === "thread/read") {
        if (params.includeTurns) throw new Error("list_turns is not supported yet");
        return { thread: fresh };
      }
      assert.equal(method, "turn/start");
      return { turn: { id: "first-turn", status: "inProgress", items: [] } };
    };
    f.bridge.managed.add("thread-a");
    await f.bridge.store.set("thread-a", { model: "deep-model", effort: "ultra" });
    await f.bridge.turn("thread-a", { text: "First message" });
    assert.deepEqual(f.rpc.calls[0], {
      method: "thread/read",
      params: { threadId: "thread-a", includeTurns: false },
    });
    const started = f.rpc.calls.find((call) => call.method === "turn/start")!;
    assert.equal(started.params.model, "deep-model");
    assert.equal(started.params.effort, "ultra");
    assert.equal(f.rpc.calls.some((call) => call.method === "thread/resume"), false);
  } finally {
    await f.cleanup();
  }
});

Deno.test("default-model thinking is validated against the effective catalog model", async () => {
  const f = await fixture();
  try {
    f.bridge.models = models.map((model) => ({
      ...model,
      isDefault: model.model === "quick-model",
    }));
    assert.throws(
      () =>
        f.bridge.validateProfile({ model: null, effort: "ultra" }, {
          model: "deep-model",
          effort: "ultra",
        }),
      isHttpError(400),
    );
    assert.deepEqual(
      f.bridge.validateProfile({ model: null, effort: null }, {
        model: "deep-model",
        effort: "ultra",
      }),
      { model: "quick-model", effort: "medium" },
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("thread browsing explicitly includes all providers without resuming or repairing history", async () => {
  const f = await fixture();
  try {
    const expected = { data: [thread()], nextCursor: "next-page" };
    f.rpc.handler = () => expected;
    assert.deepEqual(await f.bridge.list(new URLSearchParams()), expected);
    assert.deepEqual(f.rpc.calls, [{
      method: "thread/list",
      params: {
        limit: 60,
        sortKey: "updated_at",
        sortDirection: "desc",
        modelProviders: [],
        sourceKinds: ["cli", "vscode", "exec", "appServer", "unknown"],
        useStateDbOnly: true,
        archived: false,
      },
    }]);
    await f.bridge.list(
      new URLSearchParams({
        cursor: "opaque/cursor",
        search: "x".repeat(600),
        archived: "true",
        subagents: "true",
      }),
    );
    assert.deepEqual(f.rpc.calls[1].params, {
      limit: 60,
      sortKey: "updated_at",
      sortDirection: "desc",
      modelProviders: [],
      sourceKinds: [
        "subAgent",
        "subAgentReview",
        "subAgentCompact",
        "subAgentThreadSpawn",
        "subAgentOther",
      ],
      useStateDbOnly: true,
      archived: true,
      cursor: "opaque/cursor",
      searchTerm: "x".repeat(500),
    });
  } finally {
    await f.cleanup();
  }
});

Deno.test("reading existing history never resumes a thread and filters its pending requests", async () => {
  const f = await fixture();
  try {
    await f.bridge.store.set("thread-a", { model: "deep-model", effort: "ultra" });
    const a = pending("item/commandExecution/requestApproval");
    const b = { ...a, id: "pending-b", threadId: "thread-b" };
    f.bridge.requests.set(a.id, a);
    f.bridge.requests.set(b.id, b);
    const detail = await f.bridge.read("thread-a");
    assert.deepEqual(detail.thread.turns, thread().turns);
    assert.deepEqual(detail.profile, { model: "deep-model", effort: "ultra" });
    assert.equal(detail.mode, "external");
    assert.deepEqual(detail.requests, [a]);
    assert.deepEqual(f.rpc.calls, [{
      method: "thread/read",
      params: { threadId: "thread-a", includeTurns: true },
    }]);
    assert.equal(f.bridge.managed.size, 0);
    f.bridge.managed.add("thread-a");
    assert.equal((await f.bridge.read("thread-a")).mode, "managed");
  } finally {
    await f.cleanup();
  }
});

Deno.test("fresh empty chats can reopen when the runtime cannot list their uninitialized history", async () => {
  const f = await fixture();
  try {
    const path = `${f.directory}/fresh.jsonl`;
    await Deno.writeTextFile(
      path,
      JSON.stringify({ type: "session_meta", payload: { id: "thread-a" } }) + "\n",
    );
    const fresh = { ...thread(), preview: "", status: { type: "idle" }, path, turns: [] };
    const unsupported = new RpcError("list_turns is not supported yet");
    f.rpc.handler = ({ method, params }) => {
      assert.equal(method, "thread/read");
      if (params.includeTurns) throw unsupported;
      return { thread: fresh };
    };
    await f.bridge.store.set("thread-a", { model: "deep-model", effort: "ultra" });
    const reopened = new Bridge(f.bridge.config, f.rpc);
    reopened.status = { status: "ready" };
    await reopened.store.load();
    const detail = await reopened.read("thread-a");
    assert.deepEqual(detail.thread.turns, []);
    assert.deepEqual(detail.profile, { model: "deep-model", effort: "ultra" });
    assert.equal(detail.mode, "external", "Reopening an empty chat never acquires ownership");
    assert.deepEqual(f.rpc.calls, [
      { method: "thread/read", params: { threadId: "thread-a", includeTurns: true } },
      { method: "thread/read", params: { threadId: "thread-a", includeTurns: false } },
    ]);
    await Deno.writeTextFile(
      path,
      '{"type":"event_msg","payload":{"type":"task_started"}}\n',
      { append: true },
    );
    await assert.rejects(() => reopened.read("thread-a"), (error) => error === unsupported);
  } finally {
    await f.cleanup();
  }
});

Deno.test("unsupported history never becomes an empty transcript without matching empty-rollout evidence", async () => {
  const f = await fixture();
  try {
    const path = `${f.directory}/fresh.jsonl`;
    await Deno.writeTextFile(
      path,
      JSON.stringify({ type: "session_meta", payload: { id: "thread-a" } }) + "\n",
    );
    const fresh = { ...thread(), preview: "", status: { type: "idle" }, path, turns: [] };
    const unsupported = new RpcError("list_turns is not supported yet");
    for (
      const metadata of [
        { ...fresh, status: { type: "active" } },
        { ...fresh, status: { type: "systemError" } },
        { ...fresh, preview: "Existing user message" },
        { ...fresh, id: "another-thread" },
        { ...fresh, path: undefined },
      ]
    ) {
      f.rpc.handler = ({ params }) => {
        if (params.includeTurns) throw unsupported;
        return { thread: metadata };
      };
      await assert.rejects(() => f.bridge.read("thread-a"), (error) => error === unsupported);
    }
    const disconnected = new RpcError("Runtime disconnected");
    f.rpc.calls.length = 0;
    f.rpc.handler = () => {
      throw disconnected;
    };
    await assert.rejects(() => f.bridge.read("thread-a"), (error) => error === disconnected);
    assert.equal(f.rpc.calls.length, 1, "Unrelated errors must not trigger a history fallback");
  } finally {
    await f.cleanup();
  }
});

Deno.test("stored Codex model and effort are used until a local profile overrides them", async () => {
  const f = await fixture();
  try {
    const existing = { ...thread(), model: "quick-model", reasoningEffort: "medium" as const };
    f.rpc.handler = () => ({ thread: existing });
    assert.deepEqual((await f.bridge.read("thread-a")).profile, {
      model: "quick-model",
      effort: "medium",
    });
    await f.bridge.setProfile("thread-a", { model: "deep-model", effort: "high" });
    assert.deepEqual((await f.bridge.read("thread-a")).profile, {
      model: "deep-model",
      effort: "high",
    });
    assert(f.rpc.calls.every((call) => call.method === "thread/read"));
  } finally {
    await f.cleanup();
  }
});

Deno.test("sending resumes once, preserves text, and keeps each chat's execution profile independent", async () => {
  const f = await fixture();
  try {
    await f.bridge.store.set("thread-a", { model: "deep-model", effort: "ultra" });
    await f.bridge.store.set("thread-b", { model: "quick-model", effort: "medium" });
    const text = "  First line\n`literal code` $HOME  ";
    await f.bridge.turn("thread-a", { text });
    await f.bridge.turn("thread-a", { text: "Second message" });
    await f.bridge.turn("thread-b", { text: "Independent chat" });
    assert.deepEqual(
      f.rpc.calls.filter((call) => call.method === "thread/resume"),
      [
        { method: "thread/resume", params: { threadId: "thread-a", excludeTurns: true } },
        { method: "thread/resume", params: { threadId: "thread-b", excludeTurns: true } },
      ],
    );
    const starts = f.rpc.calls.filter((call) => call.method === "turn/start");
    assert.deepEqual(starts[0].params, {
      threadId: "thread-a",
      input: [{ type: "text", text, text_elements: [] }],
      model: "deep-model",
      effort: "ultra",
    });
    assert.equal(starts[1].params.model, "deep-model");
    assert.equal(starts[1].params.effort, "ultra");
    assert.equal(starts[2].params.model, "quick-model");
    assert.equal(starts[2].params.effort, "medium");
    const reloaded = new ProfileStore(f.directory);
    await reloaded.load();
    assert.deepEqual(reloaded.get("thread-a"), { model: "deep-model", effort: "ultra" });
    assert.deepEqual(reloaded.get("thread-b"), { model: "quick-model", effort: "medium" });
  } finally {
    await f.cleanup();
  }
});

Deno.test("one chat cannot accidentally submit duplicate concurrent turns", async () => {
  const f = await fixture();
  try {
    const original = f.rpc.handler;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => release = resolve);
    f.rpc.handler = async (call) => {
      if (call.method === "thread/read") await gate;
      return await original(call);
    };
    const first = f.bridge.turn("thread-a", { text: "First" });
    await assert.rejects(
      f.bridge.turn("thread-a", { text: "Duplicate" }),
      isHttpError(409, "busy"),
    );
    release();
    await first;
    await f.bridge.turn("thread-a", { text: "Allowed after first finishes" });
    assert.equal(f.rpc.calls.filter((call) => call.method === "turn/start").length, 2);
  } finally {
    await f.cleanup();
  }
});

Deno.test("steering appends exact input to the expected turn without resuming or changing profiles", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    const profile: ChatProfile = { model: "deep-model", effort: "ultra" };
    await f.bridge.store.set("thread-a", profile);
    f.rpc.handler = ({ method }) =>
      method === "thread/read" ? { thread: activeThread() } : { turnId: "active-turn" };
    const text = "  Change direction\nKeep `literal code` and $HOME  ";
    assert.deepEqual(
      await f.bridge.steer("thread-a", {
        text,
        turnId: "active-turn",
        model: "unknown-model",
        effort: "invented",
      }),
      { turnId: "active-turn" },
    );
    assert.deepEqual(f.rpc.calls, [
      { method: "thread/read", params: { threadId: "thread-a", includeTurns: true } },
      {
        method: "turn/steer",
        params: {
          threadId: "thread-a",
          expectedTurnId: "active-turn",
          input: [{ type: "text", text, text_elements: [] }],
        },
      },
    ]);
    const reloaded = new ProfileStore(f.directory);
    await reloaded.load();
    assert.deepEqual(reloaded.get("thread-a"), profile);
  } finally {
    await f.cleanup();
  }
});

Deno.test("invalid steering input is rejected before any runtime request", async () => {
  const f = await fixture();
  try {
    for (
      const body of [
        { text: " \n ", turnId: "active-turn" },
        { text: "x".repeat(200001), turnId: "active-turn" },
        { text: "Focus here" },
        { text: "Focus here", turnId: 42 },
        { text: "Focus here", turnId: " " },
        { text: "Focus here", turnId: "x".repeat(201) },
      ]
    ) {
      await assert.rejects(f.bridge.steer("thread-a", body), isHttpError(400));
    }
    assert.deepEqual(f.rpc.calls, []);
  } finally {
    await f.cleanup();
  }
});

Deno.test("steering never acquires another client's thread or falls back to a new turn", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      f.bridge.steer("thread-a", { text: "Change course", turnId: "active-turn" }),
      isHttpError(409, "owned_elsewhere"),
    );
    assert.equal(f.rpc.calls.length, 0);
    f.bridge.managed.add("thread-a");
    f.rpc.handler = () => ({ thread: activeThread() });
    await assert.rejects(
      f.bridge.steer("thread-a", { text: "Change course", turnId: "previous-turn" }),
      isHttpError(409, "stale_turn"),
    );
    f.rpc.handler = () => ({ thread: thread() });
    await assert.rejects(
      f.bridge.steer("thread-a", { text: "Change course", turnId: "old-turn" }),
      isHttpError(409, "stale_turn"),
    );
    assert(f.rpc.calls.every((call) => call.method === "thread/read"));
    assert.equal(f.bridge.store.get("thread-a"), undefined);
  } finally {
    await f.cleanup();
  }
});

Deno.test("a turn completing during steering returns a conflict without starting replacement work", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    f.rpc.handler = ({ method }) => {
      if (method === "thread/read") return { thread: activeThread() };
      throw new Error("No active turn to steer");
    };
    await assert.rejects(
      f.bridge.steer("thread-a", { text: "Change course", turnId: "active-turn" }),
      isHttpError(409, "stale_turn"),
    );
    assert.deepEqual(f.rpc.calls.map((call) => call.method), ["thread/read", "turn/steer"]);
    f.rpc.handler = ({ method }) =>
      method === "thread/read" ? { thread: activeThread() } : { turnId: "active-turn" };
    assert.deepEqual(
      await f.bridge.steer("thread-a", { text: "Try again", turnId: "active-turn" }),
      { turnId: "active-turn" },
      "A failed steering request must release the per-chat lock",
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("steering serializes chat mutations while other chats remain independent", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => release = resolve);
    const original = f.rpc.handler;
    f.rpc.handler = async (call) => {
      if (call.method === "turn/steer") {
        await gate;
        return { turnId: "active-turn" };
      }
      if (call.method === "thread/read" && call.params.threadId === "thread-a") {
        return { thread: activeThread() };
      }
      return await original(call);
    };
    const first = f.bridge.steer("thread-a", { text: "First steer", turnId: "active-turn" });
    await assert.rejects(
      f.bridge.steer("thread-a", { text: "Duplicate", turnId: "active-turn" }),
      isHttpError(409, "busy"),
    );
    await assert.rejects(
      f.bridge.turn("thread-a", { text: "Start another turn" }),
      isHttpError(409, "busy"),
    );
    await assert.rejects(
      f.bridge.setProfile("thread-a", { model: "quick-model", effort: "medium" }),
      isHttpError(409, "busy"),
    );
    await f.bridge.turn("thread-b", { text: "Independent work" });
    release();
    await first;
    assert.equal(f.rpc.calls.filter((call) => call.method === "turn/steer").length, 1);
    assert.equal(f.rpc.calls.filter((call) => call.method === "turn/start").length, 1);
  } finally {
    await f.cleanup();
  }
});

Deno.test("stale send state cannot start a second turn while a chat is active", async () => {
  const f = await fixture();
  try {
    f.rpc.handler = () => ({ thread: activeThread() });
    await assert.rejects(
      f.bridge.turn("thread-a", { text: "Continue" }),
      isHttpError(409, "owned_elsewhere"),
    );
    f.bridge.managed.add("thread-a");
    await assert.rejects(
      f.bridge.turn("thread-a", { text: "Continue" }),
      isHttpError(409, "active_turn"),
    );
    assert(f.rpc.calls.every((call) => call.method === "thread/read"));
  } finally {
    await f.cleanup();
  }
});

Deno.test("a thread owned elsewhere stays readable and is never sent a turn", async () => {
  const f = await fixture();
  try {
    const original = f.rpc.handler;
    f.rpc.handler = (call) => {
      if (call.method === "thread/resume") {
        throw new Error("thread writer is locked by another process");
      }
      return original(call);
    };
    await assert.rejects(
      f.bridge.turn("thread-a", { text: "Do something" }),
      isHttpError(409, "owned_elsewhere"),
    );
    assert.equal(f.bridge.managed.has("thread-a"), false);
    assert.equal(f.rpc.calls.some((call) => call.method === "turn/start"), false);
    assert.equal((await f.bridge.read("thread-a")).mode, "external");
  } finally {
    await f.cleanup();
  }
});

Deno.test("invalid prompt and invalid model effort never resume or send an existing chat", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.bridge.turn("thread-a", { text: " \n " }), isHttpError(400));
    await assert.rejects(f.bridge.turn("thread-a", { text: "x".repeat(200001) }), isHttpError(400));
    assert.equal(f.rpc.calls.length, 0);
    await assert.rejects(
      f.bridge.turn("thread-a", { text: "Hello", model: "quick-model", effort: "ultra" }),
      isHttpError(400),
    );
    assert.deepEqual(f.rpc.calls.map((call) => call.method), ["thread/read"]);
  } finally {
    await f.cleanup();
  }
});

Deno.test("command and file approvals accept only explicit supported decisions", () => {
  for (
    const method of [
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
    ]
  ) {
    for (const decision of ["accept", "decline", "cancel"]) {
      assert.deepEqual(buildRequestResponse(pending(method), { decision }), { decision });
    }
    for (const decision of [undefined, "acceptForSession", "approve", { accept: true }]) {
      assert.throws(() => buildRequestResponse(pending(method), { decision }), isHttpError(400));
    }
  }
});

Deno.test("user-input answers require every question and discard unrelated answers", () => {
  const request = pending("item/tool/requestUserInput", {
    questions: [{ id: "database", question: "Which database?" }, { id: "name", question: "Name?" }],
  });
  const answer = {
    answers: {
      database: { answers: ["SQLite"] },
      name: { answers: ["My project"] },
      unrelated: { answers: ["Must not reach Codex"] },
    },
  };
  assert.deepEqual(buildRequestResponse(request, answer), {
    answers: {
      database: { answers: ["SQLite"] },
      name: { answers: ["My project"] },
    },
  });
  for (
    const invalid of [
      {},
      { answers: [] },
      { answers: { database: { answers: ["SQLite"] } } },
      { answers: { database: { answers: [] }, name: { answers: ["valid"] } } },
      { answers: { database: { answers: [" "] }, name: { answers: ["valid"] } } },
      { answers: { database: { answers: [42] }, name: { answers: ["valid"] } } },
      { answers: { database: { answers: ["x".repeat(10001)] }, name: { answers: ["valid"] } } },
    ]
  ) {
    assert.throws(() => buildRequestResponse(request, invalid), isHttpError(400));
  }
  assert.throws(
    () => buildRequestResponse(pending("item/tool/requestUserInput", {}), answer),
    isHttpError(400),
  );
});

Deno.test("permission approvals grant only the original request and only for the turn", () => {
  const permissions = { fileSystem: { write: ["/workspace/project"] } };
  const request = pending("item/permissions/requestApproval", { permissions });
  assert.deepEqual(
    buildRequestResponse(request, {
      decision: "accept",
      permissions: { fileSystem: { write: ["/"] } },
      scope: "session",
    }),
    { permissions, scope: "turn" },
  );
  for (const decision of ["decline", "cancel"]) {
    assert.deepEqual(buildRequestResponse(request, { decision }), {
      permissions: {},
      scope: "turn",
    });
  }
  assert.throws(
    () => buildRequestResponse(pending("item/permissions/requestApproval"), { decision: "accept" }),
    isHttpError(400),
  );
});

Deno.test("integration forms and unknown server methods cannot implicitly grant access", () => {
  const url = pending("mcpServer/elicitation/request", { mode: "url" });
  assert.deepEqual(buildRequestResponse(url, { decision: "accept" }), {
    action: "accept",
    content: null,
    _meta: null,
  });
  const form = pending("mcpServer/elicitation/request", { mode: "form" });
  assert.throws(() => buildRequestResponse(form, { decision: "accept" }), isHttpError(400));
  assert.deepEqual(buildRequestResponse(form, { decision: "decline" }), {
    action: "decline",
    content: null,
    _meta: null,
  });
  for (const decision of ["accept", "decline", "cancel"]) {
    assert.throws(
      () => buildRequestResponse(pending("item/unrecognized/grantEverything"), { decision }),
      isHttpError(400),
    );
  }
});

Deno.test("pending approvals preserve RPC identifiers and resolve only after a successful response", async () => {
  const f = await fixture();
  try {
    const events: ServerEvent[] = [];
    f.bridge.listeners.add((event) => events.push(event));
    f.rpc.onMessage({
      id: 73,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread-a", command: "echo hello" },
    });
    assert.equal(f.bridge.requests.size, 1);
    const [request] = f.bridge.requests.values();
    assert.equal(request.rpcId, 73);
    assert.equal(request.threadId, "thread-a");
    assert.equal(events[0].type, "request");
    await assert.rejects(f.bridge.answer(request.id, { decision: "invented" }), isHttpError(400));
    assert.equal(f.bridge.requests.size, 1);
    assert.equal(f.rpc.sent.length, 0);
    f.rpc.sendError = new Error("Transport disconnected");
    await assert.rejects(
      f.bridge.answer(request.id, { decision: "accept" }),
      /Transport disconnected/,
    );
    assert.equal(f.bridge.requests.size, 1);
    f.rpc.sendError = null;
    await f.bridge.answer(request.id, { decision: "decline" });
    assert.deepEqual(f.rpc.sent, [{ id: 73, result: { decision: "decline" } }]);
    assert.equal(f.bridge.requests.size, 0);
    assert.deepEqual(events.at(-1), { type: "requestResolved", id: request.id });
    await assert.rejects(f.bridge.answer(request.id, { decision: "accept" }), isHttpError(404));
  } finally {
    await f.cleanup();
  }
});

Deno.test("server resolution, completion, and disconnect remove the relevant pending controls", async () => {
  const f = await fixture();
  try {
    for (const [id, threadId] of [["rpc-a", "thread-a"], ["rpc-b", "thread-b"]]) {
      f.rpc.onMessage({
        id,
        method: "item/fileChange/requestApproval",
        params: { threadId },
      });
    }
    f.rpc.onMessage({
      method: "serverRequest/resolved",
      params: { threadId: "thread-a", requestId: "rpc-a" },
    });
    assert.deepEqual([...f.bridge.requests.values()].map((request) => request.rpcId), ["rpc-b"]);
    f.rpc.onMessage({
      id: "rpc-c",
      method: "item/tool/requestUserInput",
      params: { threadId: "thread-c", questions: [] },
    });
    f.rpc.onMessage({ method: "turn/completed", params: { threadId: "thread-b" } });
    assert.deepEqual([...f.bridge.requests.values()].map((request) => request.rpcId), ["rpc-c"]);
    f.bridge.managed.add("thread-c");
    f.rpc.onExit(new Error("Codex exited"));
    assert.equal(f.bridge.requests.size, 0);
    assert.equal(f.bridge.managed.size, 0);
    assert.deepEqual(f.bridge.status, { status: "error", error: "Codex exited" });
    await assert.rejects(f.bridge.read("thread-c"), isHttpError(503, "disconnected"));
  } finally {
    await f.cleanup();
  }
});
