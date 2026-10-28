/** Read-only installed-runtime smoke check. Add --inference to run two disposable real chats. */
import assert from "node:assert/strict";
import type { Bootstrap, ServerEvent, ThreadDetail, ThreadSummary } from "../src/shared/types.ts";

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
