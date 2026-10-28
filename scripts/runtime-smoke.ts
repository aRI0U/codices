/** Read-only by default. --inference runs two chats; --steering tests one disposable active turn. */
import assert from "node:assert/strict";
import type {
  Bootstrap,
  ServerEvent,
  ThreadDetail,
  ThreadSummary,
  Turn,
} from "../src/shared/types.ts";

const base = `http://127.0.0.1:${Deno.env.get("CODICES_PORT") ?? "4310"}`;
async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(base + "/api" + path, {
    ...(body === undefined ? {} : {
      method: "POST",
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
      assert.deepEqual(detail.profile, { model: model.model, effort });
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
