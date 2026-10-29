import assert from "node:assert/strict";
import { applyNotification, stateOf, titleOf } from "../src/client/events.ts";
import type { ThreadDetail } from "../src/shared/types.ts";

const detail = (): ThreadDetail => ({
  thread: {
    id: "alpha",
    name: "Alpha",
    preview: "First request",
    cwd: "/tmp/project",
    createdAt: 1,
    updatedAt: 1,
    status: { type: "idle" },
    turns: [],
  },
  mode: "managed",
  profile: { model: "model-a", effort: "high" },
  requests: [],
});

Deno.test("stream deltas stay within their thread and preserve independently streamed items", () => {
  const alpha = detail();
  const beta = detail();
  beta.thread.id = "beta";
  let next = applyNotification(alpha, "turn/started", {
    turn: { id: "turn-a", status: "inProgress", items: [] },
  });
  next = applyNotification(next, "item/agentMessage/delta", {
    turnId: "turn-a",
    itemId: "message-a",
    delta: "Hello ",
  });
  next = applyNotification(next, "item/agentMessage/delta", {
    turnId: "turn-a",
    itemId: "message-a",
    delta: "world",
  });
  next = applyNotification(next, "item/commandExecution/outputDelta", {
    turnId: "turn-a",
    itemId: "command-a",
    delta: "42 passed\n",
  });
  assert.equal(next.thread.turns[0].items[0].text, "Hello world");
  assert.equal(next.thread.turns[0].items[1].aggregatedOutput, "42 passed\n");
  assert.equal(alpha.thread.turns.length, 0, "Reducer must not mutate previous snapshots");
  assert.equal(beta.thread.turns.length, 0, "Other pane must retain independent state");
  const completed = applyNotification(next, "turn/completed", {
    turn: { id: "turn-a", status: "completed", items: [] },
  });
  assert.equal(
    completed.thread.turns[0].items.length,
    2,
    "Empty lifecycle snapshot must preserve streamed items",
  );
  assert.equal(stateOf(completed), "done");
});

Deno.test("attention classification follows pending input, busy flags, and failed turn state", () => {
  const current = detail();
  assert.equal(stateOf(current), "idle");
  current.thread.status = { type: "active" };
  assert.equal(stateOf(current), "working");
  current.thread.status.activeFlags = ["waitingOnApproval"];
  assert.equal(stateOf(current), "waiting");
  current.thread.status = { type: "idle" };
  current.thread.turns.push({
    id: "failed",
    status: "failed",
    items: [],
    error: { message: "Limit reached" },
  });
  assert.equal(stateOf(current), "failed");
  current.requests.push({
    id: "approval",
    rpcId: 1,
    method: "item/commandExecution/requestApproval",
    threadId: "alpha",
    params: {},
    createdAt: 1,
  });
  assert.equal(
    stateOf(current),
    "waiting",
    "Unanswered request should be visible over prior failure",
  );
  assert.equal(titleOf({ name: "  ", preview: "First line\nSecond line" }), "First line");
});

Deno.test("pending approval changes clear when a new turn starts, preserving older snapshots", () => {
  const pending = detail();
  pending.permissionUpdate = "next-turn";
  const completed = applyNotification(pending, "turn/completed", {
    turn: { id: "old-turn", status: "completed", items: [] },
  });
  assert.equal(completed.permissionUpdate, "next-turn");
  const started = applyNotification(completed, "turn/started", {
    turn: { id: "new-turn", status: "inProgress", items: [] },
  });
  assert.equal(started.permissionUpdate, undefined);
  assert.equal(pending.permissionUpdate, "next-turn");
});
