/** Read-only by default. Optional flags exercise disposable chats; --profiles never runs inference. */
import assert from "node:assert/strict";
import { listenAddress, localOrigin } from "../src/server/config.ts";
import type {
  ApprovalMode,
  BillingHistory,
  Bootstrap,
  ChatProfile,
  ServerEvent,
  ThreadDetail,
  ThreadSummary,
  Turn,
} from "../src/shared/types.ts";

const base = localOrigin(listenAddress());
async function api<T>(path: string, body?: unknown, method: "POST" | "PATCH" = "POST"): Promise<T> {
  const response = await fetch(base + "/api" + path, {
    ...(body === undefined ? {} : {
      method,
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    signal: AbortSignal.timeout(90000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${path}: ${result.error ?? response.statusText}`);
  return result as T;
}
const bootstrap = await api<Bootstrap>("/bootstrap");
assert.equal(
  bootstrap.connection.status,
  "ready",
  "Start Codices and wait for the Codex connection",
);
assert.ok(bootstrap.models.length, "Runtime must expose the model catalog");
if (Deno.args.includes("--billing")) {
  assert.equal(bootstrap.capabilities?.billingHistory, true, "Start a server with billing history");
  const billing = await api<BillingHistory>("/billing/history");
  assert.equal(billing.timeZone, "UTC");
  assert.ok(Number.isFinite(Date.parse(billing.fetchedAt)));
  assert.ok(Array.isArray(billing.days));
  const dates = new Set<string>();
  let previous = "";
  for (const day of billing.days) {
    assert.match(day.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(day.date > previous && !dates.has(day.date), "Daily history is sorted and unique");
    dates.add(day.date);
    previous = day.date;
    assert.ok(day.tokens === null || (Number.isSafeInteger(day.tokens) && day.tokens >= 0));
    assert.ok(day.trackedCreditsMicros === null || /^\d+$/.test(day.trackedCreditsMicros));
  }
  if (billing.account.accountId && bootstrap.account?.workspaceRouting?.chatgptAccountId) {
    assert.equal(billing.account.accountId, bootstrap.account.workspaceRouting.chatgptAccountId);
  }
  assert.ok(!billing.tracking.available || billing.account.spendUnit === "credits");
  if (billing.usdQuote) {
    assert.match(billing.usdQuote.creditsMicros, /^\d+$/);
    assert.ok(BigInt(billing.usdQuote.creditsMicros) > 0n);
    assert.match(billing.usdQuote.usdMicros, /^\d+$/);
    assert.ok(Number.isFinite(Date.parse(billing.usdQuote.updatedAt)));
    assert.ok(
      billing.usdQuote.totalTokens === null ||
        (Number.isSafeInteger(billing.usdQuote.totalTokens) && billing.usdQuote.totalTokens > 0),
    );
  }
  if (Deno.args.includes("--usd")) {
    assert.ok(billing.usdQuote, "The current account must report a native USD conversion quote");
  }
  console.log(
    `Billing history readable; ${billing.days.length} dated buckets; token history ${
      billing.tokenHistoryAvailable ? "available" : "not reported"
    }; credit tracking ${
      billing.tracking.available ? "available" : "not reported"
    }; USD conversion ${billing.usdQuote ? "available" : "not reported"}; no model requests.`,
  );
}
const ids = new Set<string>();
let cursor: string | null = null;
let example: ThreadSummary | undefined;
do {
  const result: { data: ThreadSummary[]; nextCursor: string | null } = await api(
    `/threads${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
  );
  for (const thread of result.data) {
    assert.ok(thread.id && thread.cwd);
    ids.add(thread.id);
    if (!example || (!example.preview && thread.preview)) example = thread;
  }
  assert.notEqual(result.nextCursor, cursor || "", "Pagination must advance");
  cursor = result.nextCursor;
} while (cursor);
if (example) {
  const detail = await api<ThreadDetail>(`/threads/${example.id}`);
  assert.equal(detail.thread.id, example.id);
  assert.ok(Array.isArray(detail.thread.turns));
  console.log(
    `Saved chat history readable; ${detail.thread.turns.length} turns in sampled conversation.`,
  );
}
const archived = await api<{ data: ThreadSummary[] }>("/threads?archived=true");
console.log(
  `Runtime ready; ${bootstrap.models.length} models; ${ids.size} saved chats; ${archived.data.length} archived chats on first page.`,
);

if (Deno.args.includes("--permissions")) {
  assert.equal(
    bootstrap.capabilities?.approvalModes,
    true,
    "Start a server with approval-mode support",
  );
  const observed = new Map<string, Record<string, unknown>>();
  const abort = new AbortController();
  const response = await fetch(base + "/api/events", { signal: abort.signal });
  const stream = (async () => {
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      buffer += decoder.decode(chunk, { stream: true });
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!block.startsWith("data: ")) continue;
        const event = JSON.parse(block.slice(6)) as ServerEvent;
        if (event.type === "notification" && event.method === "thread/settings/updated") {
          observed.set(
            String(event.params.threadId),
            event.params.threadSettings as Record<string, unknown>,
          );
        }
      }
    }
  })().catch((error) => {
    if (!abort.signal.aborted) throw error;
  });
  let createdId: string | undefined;
  try {
    const result = await api<{ thread: ThreadSummary; profile: ChatProfile }>("/threads", {
      cwd: Deno.cwd(),
      title: "Codices approval settings verification",
    });
    createdId = result.thread.id;
    assert.equal(result.profile.approvalMode, "auto", "New chats must default to automatic review");
    const initial = await api<ThreadDetail>(`/threads/${createdId}`);
    assert.equal(initial.profile.approvalMode, "auto");
    assert.deepEqual(initial.thread.turns, [], "This check must not run a model");
    const presets: [ApprovalMode, string, string, string][] = [
      ["ask", "on-request", "user", "workspaceWrite"],
      ["auto", "on-request", "auto_review", "workspaceWrite"],
      ["full", "never", "user", "dangerFullAccess"],
      ["read-only", "on-request", "user", "readOnly"],
    ];
    for (const [mode, policy, reviewer, sandbox] of presets) {
      observed.delete(createdId);
      const saved: { profile: ChatProfile; permissionUpdate?: string } = await api<{
        profile: ChatProfile;
        permissionUpdate?: string;
      }>(
        `/threads/${createdId}/profile`,
        { approvalMode: mode },
        "PATCH",
      );
      assert.equal(saved.profile.approvalMode, mode);
      assert.equal(saved.permissionUpdate, "applied");
      const deadline = Date.now() + 5000;
      while (!observed.has(createdId) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const effective = observed.get(createdId);
      assert.ok(effective, "The runtime must report its actual applied permission settings");
      assert.equal(effective.approvalPolicy, policy);
      assert.equal(effective.approvalsReviewer, reviewer);
      assert.equal((effective.sandboxPolicy as { type: string }).type, sandbox);
      const reopened: ThreadDetail = await api<ThreadDetail>(`/threads/${createdId}`);
      assert.equal(reopened.profile.approvalMode, mode);
      assert.deepEqual(reopened.thread.turns, []);
    }
    console.log(
      "Real permissions passed: automatic default, four applied presets, runtime-confirmed reviewers/sandboxes, saved modes, and no model turns.",
    );
  } finally {
    try {
      if (createdId) await api(`/threads/${createdId}/archive`, {});
    } finally {
      abort.abort();
      await stream;
    }
  }
}

if (Deno.args.includes("--profiles")) {
  const candidates = bootstrap.models.filter((model) =>
    model.supportedReasoningEfforts.some((entry) =>
      entry.reasoningEffort !== model.defaultReasoningEffort
    ) && new Set(model.supportedReasoningEfforts.map((entry) => entry.reasoningEffort)).size >= 2
  );
  const model = candidates.find((entry) => entry.model === "gpt-6-luna") ?? candidates[0];
  assert.ok(model, "The profile check requires a model with two supported thinking levels");
  const nonDefault = model.supportedReasoningEfforts.filter((entry) =>
    entry.reasoningEffort !== model.defaultReasoningEffort
  );
  const initial: ChatProfile = {
    model: model.model,
    effort: (nonDefault.find((entry) => entry.reasoningEffort === "low") ?? nonDefault[0])
      .reasoningEffort,
    approvalMode: "read-only",
  };
  const changed: ChatProfile = {
    model: model.model,
    effort: model.supportedReasoningEfforts.find((entry) =>
      entry.reasoningEffort === model.defaultReasoningEffort
    )?.reasoningEffort ??
      model.supportedReasoningEfforts.find((entry) =>
        entry.reasoningEffort !== initial.effort
      )!
        .reasoningEffort,
    approvalMode: "read-only",
  };
  let createdId: string | undefined;
  let failure: unknown;
  try {
    const result = await api<{ thread: ThreadSummary; profile: ChatProfile }>("/threads", {
      cwd: Deno.cwd(),
      title: "Codices empty-chat settings verification",
      ...initial,
      sandbox: "read-only",
      approvalPolicy: "on-request",
    });
    createdId = result.thread.id;
    assert.deepEqual(result.profile, initial, "Creation must return the selected thinking level");
    const empty = await api<ThreadDetail>(`/threads/${createdId}`);
    assert.deepEqual(empty.profile, initial, "Opening a new chat must preserve its settings");
    assert.deepEqual(empty.thread.turns, [], "No prompt or inference is needed to edit settings");
    const patched = await api<{ profile: ChatProfile }>(
      `/threads/${createdId}/profile`,
      changed,
      "PATCH",
    );
    assert.deepEqual(patched.profile, changed, "An empty chat must accept a new thinking level");
    const reopened = await api<ThreadDetail>(`/threads/${createdId}`);
    assert.deepEqual(reopened.profile, changed, "Reopening must retain the updated thinking level");
    assert.deepEqual(reopened.thread.turns, [], "Changing settings must not start a turn");
    const restored = await api<{ profile: ChatProfile }>(
      `/threads/${createdId}/profile`,
      initial,
      "PATCH",
    );
    assert.deepEqual(restored.profile, initial);
    const reread = await api<ThreadDetail>(`/threads/${createdId}`);
    assert.deepEqual(reread.profile, initial, "Repeated edits must not revert to model defaults");
    assert.deepEqual(reread.thread.turns, []);
    console.log(
      "Real profiles passed: explicit non-default thinking at creation, empty-chat edits, reopened settings, and no model turns.",
    );
  } catch (error) {
    failure = error;
  } finally {
    if (createdId) {
      try {
        await api(`/threads/${createdId}/archive`, {});
      } catch (error) {
        failure = failure
          ? new AggregateError([failure, error], "Profile verification and cleanup failed")
          : error;
      }
    }
  }
  if (failure) throw failure;
}

if (Deno.args.includes("--inference")) {
  const candidates = bootstrap.models.slice(0, 2);
  const created: string[] = [];
  const completed = new Set<string>();
  let streamed = 0;
  const abort = new AbortController();
  const response = await fetch(base + "/api/events", { signal: abort.signal });
  const stream = (async () => {
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const bytes of response.body!) {
      buffer += decoder.decode(bytes, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!block.startsWith("data: ")) continue;
        const event = JSON.parse(block.slice(6)) as ServerEvent;
        if (event.type !== "notification" || !created.includes(String(event.params.threadId))) {
          continue;
        }
        if (event.method === "item/agentMessage/delta") streamed++;
        if (event.method === "turn/completed") {
          assert.equal((event.params.turn as { status: string }).status, "completed");
          completed.add(String(event.params.threadId));
        }
      }
    }
  })().catch((error) => {
    if (!abort.signal.aborted) throw error;
  });
  try {
    for (const [index, model] of candidates.entries()) {
      const effort =
        model.supportedReasoningEfforts[Math.min(index, model.supportedReasoningEfforts.length - 1)]
          ?.reasoningEffort ?? model.defaultReasoningEffort;
      const result = await api<{ thread: ThreadSummary }>("/threads", {
        cwd: Deno.cwd(),
        title: "Codices connection verification",
        model: model.model,
        effort,
        sandbox: "read-only",
        approvalPolicy: "on-request",
      });
      created.push(result.thread.id);
      const detail = await api<ThreadDetail>(`/threads/${result.thread.id}`);
      assert.deepEqual(detail.profile, { model: model.model, effort, approvalMode: "read-only" });
      await api(`/threads/${result.thread.id}/turns`, {
        text:
          "Connection smoke test: reply with exactly CODEX_OK. Do not call tools or change files.",
      });
    }
    const deadline = Date.now() + 150000;
    while (completed.size < created.length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(
      completed.size,
      created.length,
      "Wait for terminal completion, not just text deltas",
    );
    for (const id of created) {
      const detail = await api<ThreadDetail>(`/threads/${id}`);
      assert.ok(
        detail.thread.turns.some((t) =>
          t.items.some((i) => i.type === "agentMessage" && i.text?.includes("CODEX_OK"))
        ),
      );
    }
    assert.ok(streamed > 0, "Must observe streamed messages");
    console.log(
      `Real inference passed: ${created.length} independent profiles, ${streamed} deltas, terminal completion, and persisted responses.`,
    );
  } finally {
    for (const id of created) {
      await api(`/threads/${id}/archive`, {}).catch((error) =>
        console.error(`Could not archive verification chat ${id}: ${error.message}`)
      );
    }
    abort.abort();
    await stream;
  }
}

if (Deno.args.includes("--steering")) {
  const model = bootstrap.models.find((entry) => entry.model === "gpt-6-luna") ??
    bootstrap.models[0];
  const effort = model.supportedReasoningEfforts.find((entry) => entry.reasoningEffort === "low")
    ?.reasoningEffort ?? model.defaultReasoningEffort;
  const steeringText =
    "Replace the previous instruction: reply with exactly CODEX_STEER_OK. Do not call tools or change files.";
  let createdId: string | undefined;
  let failure: unknown;
  const cleanupErrors: unknown[] = [];
  try {
    const result = await api<{ thread: ThreadSummary }>("/threads", {
      cwd: Deno.cwd(),
      title: "Codices steering verification",
      model: model.model,
      effort,
      sandbox: "read-only",
      approvalPolicy: "on-request",
    });
    createdId = result.thread.id;
    const started = await api<{ turn: Turn }>(`/threads/${createdId}/turns`, {
      text:
        "Connection steering smoke test: reply with exactly CODEX_BEFORE. Do not call tools or change files.",
    });
    assert.equal(started.turn.status, "inProgress", "The test needs an active turn to steer");
    const steered = await api<{ turnId: string }>(`/threads/${createdId}/steer`, {
      text: steeringText,
      turnId: started.turn.id,
    });
    assert.equal(steered.turnId, started.turn.id, "Steering must target the original active turn");
    let detail: ThreadDetail;
    const deadline = Date.now() + 150000;
    do {
      detail = await api<ThreadDetail>(`/threads/${createdId}`);
      assert.equal(detail.requests.length, 0, "This no-tools test must not require approvals");
      const turn = detail.thread.turns.find((entry) => entry.id === started.turn.id);
      if (turn && turn.status !== "inProgress") break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } while (Date.now() < deadline);
    assert.equal(detail.thread.turns.length, 1, "Steering must not start an additional turn");
    const turn = detail.thread.turns[0];
    assert.equal(turn.id, started.turn.id);
    assert.equal(turn.status, "completed", "Steered turn must reach terminal completion");
    assert.ok(
      turn.items.some((item) =>
        item.type === "userMessage" &&
        item.content?.some((content) => content.text === steeringText)
      ),
      "The steering message must be preserved in the original turn",
    );
    assert.ok(
      turn.items.some((item) =>
        item.type === "agentMessage" && item.text?.includes("CODEX_STEER_OK")
      ),
      "The final response must reflect the steering instruction",
    );
    assert.ok(
      turn.items.every((item) => !["commandExecution", "fileChange"].includes(item.type)),
      "The connection check must not run commands or modify files",
    );
    console.log(
      "Real steering passed: accepted active turn, one completed turn, persisted steering message, and updated response.",
    );
  } catch (error) {
    failure = error;
  } finally {
    if (createdId) {
      try {
        let detail = await api<ThreadDetail>(`/threads/${createdId}`);
        const active = detail.thread.turns.find((turn) => turn.status === "inProgress");
        if (active) {
          await api(`/threads/${createdId}/interrupt`, { turnId: active.id });
          const stopDeadline = Date.now() + 5000;
          do {
            await new Promise((resolve) => setTimeout(resolve, 100));
            detail = await api<ThreadDetail>(`/threads/${createdId}`);
          } while (
            detail.thread.turns.some((turn) => turn.status === "inProgress") &&
            Date.now() < stopDeadline
          );
        }
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        await api(`/threads/${createdId}/archive`, {});
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }
  if (failure || cleanupErrors.length) {
    throw new AggregateError(
      [...(failure ? [failure] : []), ...cleanupErrors],
      "Real steering verification or disposable-chat cleanup failed",
    );
  }
}
