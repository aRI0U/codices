import assert from "node:assert/strict";
import { Bridge, HttpError } from "../src/server/bridge.ts";
import { CodexRpc, RpcError, type RpcMessage } from "../src/server/rpc.ts";
import { ProfileStore } from "../src/server/store.ts";
import { approvalPreset } from "../src/shared/permissions.ts";
import type { ApprovalMode, ChatProfile, Thread } from "../src/shared/types.ts";

type Call = { method: string; params: Record<string, unknown> };
class PermissionsRpc extends CodexRpc {
  calls: Call[] = [];
  replies: RpcMessage[] = [];
  handler: (call: Call) => unknown | Promise<unknown> = () => ({});
  override call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const call = { method, params };
    this.calls.push(call);
    return Promise.resolve().then(() => this.handler(call)) as Promise<T>;
  }
  override async send(message: RpcMessage) {
    this.replies.push(message);
    await Promise.resolve();
  }
}

async function fixture() {
  const directory = await Deno.makeTempDir({ prefix: "codices-permissions-test-" });
  const rpc = new PermissionsRpc();
  const bridge = new Bridge({
    root: directory,
    dataDir: directory,
    home: directory,
    codexBin: "unused",
    port: 4310,
    host: "127.0.0.1",
  }, rpc);
  bridge.status = { status: "ready" };
  bridge.models = [{
    id: "model-a",
    model: "model-a",
    displayName: "Model A",
    description: "Test model",
    isDefault: true,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [
      { reasoningEffort: "medium", description: "Medium" },
      { reasoningEffort: "high", description: "High" },
    ],
  }];
  const thread: Thread = {
    id: "thread-a",
    cwd: directory,
    preview: "",
    createdAt: 1,
    updatedAt: 1,
    status: { type: "idle" },
    turns: [],
  };
  rpc.handler = ({ method }) => {
    if (method === "thread/read") return { thread: structuredClone(thread) };
    if (method === "thread/start") {
      return { thread: structuredClone(thread), model: "model-a", reasoningEffort: "medium" };
    }
    if (method === "turn/start") {
      return { turn: { id: "active-turn", status: "inProgress", items: [] } };
    }
    if (method === "turn/settings/update") return { status: "applied" };
    return {};
  };
  await bridge.store.load();
  return {
    bridge,
    rpc,
    thread,
    directory,
    close: () => Deno.remove(directory, { recursive: true }),
  };
}

const profile = (approvalMode?: ApprovalMode): ChatProfile => ({
  model: "model-a",
  effort: "medium",
  ...(approvalMode ? { approvalMode } : {}),
});

Deno.test("approval presets keep automatic review sandboxed and reserve full access for its explicit mode", () => {
  const auto = approvalPreset("auto", "/work/project");
  assert.equal(auto.sandbox, "workspace-write");
  assert.equal(auto.approvalPolicy, "on-request");
  assert.equal(auto.approvalsReviewer, "auto_review");
  assert.deepEqual(auto.sandboxPolicy, {
    type: "workspaceWrite",
    writableRoots: ["/work/project"],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  });
  const ask = approvalPreset("ask", "/work/project");
  assert.deepEqual(ask.sandboxPolicy, auto.sandboxPolicy);
  assert.equal(ask.approvalsReviewer, "user");
  assert.equal(ask.approvalPolicy, "on-request");
  const full = approvalPreset("full", "/work/project");
  assert.equal(full.sandbox, "danger-full-access");
  assert.equal(full.approvalPolicy, "never");
  assert.deepEqual(full.sandboxPolicy, { type: "dangerFullAccess" });
  const readOnly = approvalPreset("read-only", "/work/project");
  assert.equal(readOnly.sandbox, "read-only");
  assert.equal(readOnly.approvalsReviewer, "user");
  assert.deepEqual(readOnly.sandboxPolicy, { type: "readOnly", networkAccess: false });
});

Deno.test("new chats default to real automatic review and explicit modes persist independently", async () => {
  const f = await fixture();
  try {
    const created = await f.bridge.create({ cwd: f.directory });
    assert.deepEqual(created.profile, profile("auto"));
    const started = f.rpc.calls.find((call) => call.method === "thread/start")!;
    assert.equal(started.params.approvalPolicy, "on-request");
    assert.equal(started.params.approvalsReviewer, "auto_review");
    assert.equal(started.params.sandbox, "workspace-write");
    for (const approvalMode of ["ask", "full", "read-only"] as const) {
      f.rpc.calls.length = 0;
      const result = await f.bridge.create({ cwd: f.directory, approvalMode });
      assert.equal(result.profile.approvalMode, approvalMode);
      const expected = approvalPreset(approvalMode, f.directory);
      assert.equal(f.rpc.calls[0].params.approvalsReviewer, expected.approvalsReviewer);
      assert.equal(f.rpc.calls[0].params.approvalPolicy, expected.approvalPolicy);
      assert.equal(f.rpc.calls[0].params.sandbox, expected.sandbox);
    }
    const reloaded = new ProfileStore(f.directory);
    await reloaded.load();
    assert.equal(reloaded.get("thread-a")?.approvalMode, "read-only");
    assert.equal(f.rpc.replies.length, 0, "Selecting a mode must never fabricate approval answers");
  } finally {
    await f.close();
  }
});

Deno.test("legacy read-only and custom creation requests retain their explicit restrictions", async () => {
  const f = await fixture();
  try {
    const readOnly = await f.bridge.create({ cwd: f.directory, sandbox: "read-only" });
    assert.equal(readOnly.profile.approvalMode, "read-only");
    assert.equal(f.rpc.calls[0].params.sandbox, "read-only");
    f.rpc.calls.length = 0;
    const custom = await f.bridge.create({ cwd: f.directory, approvalPolicy: "untrusted" });
    assert.equal(custom.profile.approvalMode, undefined);
    assert.equal(f.rpc.calls[0].params.approvalPolicy, "untrusted");
    assert.equal(f.rpc.calls[0].params.approvalsReviewer, "user");
    await assert.rejects(
      () => f.bridge.create({ cwd: f.directory, sandbox: "danger-full-access" }),
      (error) => error instanceof HttpError && error.status === 400,
    );
  } finally {
    await f.close();
  }
});

Deno.test("profile updates preserve approval modes and invalid modes cannot change saved state", async () => {
  const f = await fixture();
  try {
    await f.bridge.store.set("thread-a", profile("auto"));
    const changed = await f.bridge.setProfile("thread-a", { effort: "high" });
    assert.deepEqual(changed.profile, { ...profile("auto"), effort: "high" });
    assert.deepEqual(f.rpc.calls.map((call) => call.method), ["thread/read"]);
    for (const approvalMode of ["never", null, {}, ""] as const) {
      await assert.rejects(
        () => f.bridge.setProfile("thread-a", { approvalMode }),
        (error) => error instanceof HttpError && error.status === 400,
      );
    }
    assert.deepEqual(f.bridge.store.get("thread-a"), changed.profile);
  } finally {
    await f.close();
  }
});

Deno.test("legacy profiles inherit existing runtime permissions while explicit modes apply on resume and send", async () => {
  const f = await fixture();
  try {
    await f.bridge.store.set("thread-a", profile());
    await f.bridge.turn("thread-a", { text: "Legacy chat" });
    const legacyResume = f.rpc.calls.find((call) => call.method === "thread/resume")!;
    const legacyTurn = f.rpc.calls.find((call) => call.method === "turn/start")!;
    assert.deepEqual(legacyResume.params, { threadId: "thread-a", excludeTurns: true });
    for (const field of ["approvalPolicy", "approvalsReviewer", "sandboxPolicy"]) {
      assert.equal(field in legacyTurn.params, false);
    }
    f.bridge.managed.delete("thread-a");
    f.rpc.calls.length = 0;
    await f.bridge.store.set("thread-a", profile("auto"));
    await f.bridge.turn("thread-a", { text: "Automatic review" });
    const resume = f.rpc.calls.find((call) => call.method === "thread/resume")!;
    const turn = f.rpc.calls.find((call) => call.method === "turn/start")!;
    assert.equal(resume.params.approvalsReviewer, "auto_review");
    assert.equal(resume.params.approvalPolicy, "on-request");
    assert.equal(resume.params.sandbox, "workspace-write");
    assert.equal(turn.params.approvalsReviewer, "auto_review");
    assert.equal(turn.params.approvalPolicy, "on-request");
    assert.deepEqual(turn.params.sandboxPolicy, approvalPreset("auto", f.directory).sandboxPolicy);
  } finally {
    await f.close();
  }
});

Deno.test("sending with an outdated profile preserves the most recently saved approval mode", async () => {
  const f = await fixture();
  try {
    const outdated = profile("full");
    await f.bridge.store.set("thread-a", outdated);
    await f.bridge.setProfile("thread-a", { approvalMode: "read-only" });
    await f.bridge.turn("thread-a", { text: "Review this project.", ...outdated });
    const readOnly = approvalPreset("read-only", f.directory);
    const resume = f.rpc.calls.find((call) => call.method === "thread/resume")!;
    const turn = f.rpc.calls.find((call) => call.method === "turn/start")!;
    assert.equal(resume.params.sandbox, readOnly.sandbox);
    assert.equal(turn.params.approvalPolicy, readOnly.approvalPolicy);
    assert.equal(turn.params.approvalsReviewer, readOnly.approvalsReviewer);
    assert.deepEqual(turn.params.sandboxPolicy, readOnly.sandboxPolicy);
    assert.deepEqual(f.bridge.store.get("thread-a"), profile("read-only"));
  } finally {
    await f.close();
  }
});

Deno.test("an idle managed chat applies mode changes immediately without reading history", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    await f.bridge.store.set("thread-a", profile("ask"));
    const result = await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.deepEqual(result, { profile: profile("auto"), permissionUpdate: "applied" });
    assert.deepEqual(f.rpc.calls, [
      { method: "thread/read", params: { threadId: "thread-a", includeTurns: false } },
      {
        method: "thread/settings/update",
        params: {
          threadId: "thread-a",
          approvalPolicy: "on-request",
          approvalsReviewer: "auto_review",
          sandboxPolicy: approvalPreset("auto", f.directory).sandboxPolicy,
        },
      },
    ]);
  } finally {
    await f.close();
  }
});

Deno.test("active reviewer changes target the current turn and completion races remain explicit", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    f.thread.status = { type: "active" };
    f.rpc.onMessage({
      method: "turn/started",
      params: {
        threadId: "thread-a",
        turn: { id: "active-turn", status: "inProgress", items: [] },
      },
    });
    await f.bridge.store.set("thread-a", profile("ask"));
    const result = await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.equal(result.permissionUpdate, "applied");
    assert.deepEqual(f.rpc.calls.at(-1), {
      method: "turn/settings/update",
      params: { threadId: "thread-a", turnId: "active-turn", approvalsReviewer: "auto_review" },
    });
    const previous = f.rpc.handler;
    f.rpc.handler = (call) =>
      call.method === "turn/settings/update" ? { status: "targetUnavailable" } : previous(call);
    const race = await f.bridge.setProfile("thread-a", { approvalMode: "ask" });
    assert.equal(race.permissionUpdate, "next-turn");
    assert.equal(f.bridge.store.get("thread-a")?.approvalMode, "ask");
    assert.equal(f.rpc.replies.length, 0);
  } finally {
    await f.close();
  }
});

Deno.test("active sandbox changes and externally owned chat changes are saved for the next turn", async () => {
  const f = await fixture();
  try {
    await f.bridge.store.set("thread-a", profile("ask"));
    const external = await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.equal(external.permissionUpdate, "next-turn");
    assert.deepEqual(f.rpc.calls.map((call) => call.method), ["thread/read"]);
    f.bridge.managed.add("thread-a");
    f.thread.status = { type: "active" };
    f.rpc.onMessage({
      method: "turn/started",
      params: {
        threadId: "thread-a",
        turn: { id: "active-turn", status: "inProgress", items: [] },
      },
    });
    const full = await f.bridge.setProfile("thread-a", { approvalMode: "full" });
    assert.equal(full.permissionUpdate, "next-turn");
    assert.equal(f.bridge.store.get("thread-a")?.approvalMode, "full");
  } finally {
    await f.close();
  }
});

Deno.test("profile storage failures prevent live settings updates and turn start", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    f.bridge.store.set = () => Promise.reject(new Error("Profile storage unavailable"));
    await assert.rejects(
      () => f.bridge.setProfile("thread-a", { approvalMode: "full" }),
      /Profile storage unavailable/,
    );
    f.bridge.managed.delete("thread-a");
    await assert.rejects(
      () => f.bridge.turn("thread-a", { text: "Send fixture message" }),
      /Profile storage unavailable/,
    );
    assert.deepEqual(f.rpc.calls.map((call) => call.method), ["thread/read", "thread/read"]);
  } finally {
    await f.close();
  }
});

Deno.test("unsupported live settings methods defer honestly but managed-policy rejections do not persist", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    await f.bridge.store.set("thread-a", profile("ask"));
    const previous = f.rpc.handler;
    f.rpc.handler = (call) => {
      if (call.method === "thread/settings/update") throw new RpcError("Method not found", -32601);
      return previous(call);
    };
    const pending = await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.equal(pending.permissionUpdate, "next-turn");
    assert.equal(f.bridge.store.get("thread-a")?.approvalMode, "auto");
  } finally {
    await f.close();
  }
  const rejected = await fixture();
  try {
    rejected.bridge.managed.add("thread-a");
    await rejected.bridge.store.set("thread-a", profile("ask"));
    const previous = rejected.rpc.handler;
    rejected.rpc.handler = (call) => {
      if (call.method === "thread/settings/update") {
        throw new RpcError("Approval mode is not supported by managed requirements");
      }
      return previous(call);
    };
    await assert.rejects(
      () => rejected.bridge.setProfile("thread-a", { approvalMode: "auto" }),
      /managed requirements/,
    );
    assert.deepEqual(rejected.bridge.store.get("thread-a"), profile("ask"));
  } finally {
    await rejected.close();
  }
});

Deno.test("pending sandbox changes remain visible after reopening and clear when the current turn ends", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    f.thread.status = { type: "active" };
    const turn = { id: "active-turn", status: "inProgress", items: [] };
    f.rpc.onMessage({ method: "turn/started", params: { threadId: "thread-a", turn } });
    await f.bridge.store.set("thread-a", profile("full"));
    const changed = await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.equal(changed.permissionUpdate, "next-turn");
    const reopened = await f.bridge.read("thread-a");
    assert.equal(reopened.profile.approvalMode, "auto");
    assert.equal(
      reopened.permissionUpdate,
      "next-turn",
      "A reload must retain the active sandbox warning",
    );
    const effort = await f.bridge.setProfile("thread-a", { effort: "high" });
    assert.equal(
      effort.permissionUpdate,
      "next-turn",
      "Editing another setting must retain the warning",
    );
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, "next-turn");
    f.thread.status = { type: "idle" };
    f.rpc.onMessage({
      method: "turn/completed",
      params: {
        threadId: "thread-a",
        turn: { ...turn, status: "completed" },
      },
    });
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, undefined);

    f.bridge.managed.delete("thread-a");
    f.thread.status = { type: "active" };
    assert.equal(
      (await f.bridge.read("thread-a")).permissionUpdate,
      "next-turn",
      "A saved mode cannot claim to have changed another client's active sandbox",
    );
  } finally {
    await f.close();
  }
});

Deno.test("unsupported pending modes survive completion until a send applies them, and cleanup clears notices", async () => {
  const f = await fixture();
  try {
    f.bridge.managed.add("thread-a");
    f.thread.status = { type: "active" };
    const turn = { id: "active-turn", status: "inProgress", items: [] };
    f.rpc.onMessage({ method: "turn/started", params: { threadId: "thread-a", turn } });
    await f.bridge.store.set("thread-a", profile("ask"));
    const previous = f.rpc.handler;
    f.rpc.handler = (call) => {
      if (call.method === "thread/settings/update") throw new RpcError("Method not found", -32601);
      return previous(call);
    };
    await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, "next-turn");
    f.thread.status = { type: "idle" };
    f.rpc.onMessage({
      method: "turn/completed",
      params: {
        threadId: "thread-a",
        turn: { ...turn, status: "completed" },
      },
    });
    assert.equal(
      (await f.bridge.read("thread-a")).permissionUpdate,
      "next-turn",
      "An unsupported settings API has not applied the future mode at completion",
    );
    await f.bridge.turn("thread-a", { text: "Apply the selected mode" });
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, undefined);
    await f.bridge.setProfile("thread-a", { approvalMode: "ask" });
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, "next-turn");
    await f.bridge.archive("thread-a");
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, undefined);
    f.bridge.managed.add("thread-a");
    await f.bridge.setProfile("thread-a", { approvalMode: "auto" });
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, "next-turn");
    f.rpc.onExit(new Error("Disconnected"));
    f.bridge.status = { status: "ready" };
    assert.equal((await f.bridge.read("thread-a")).permissionUpdate, undefined);
  } finally {
    await f.close();
  }
});
