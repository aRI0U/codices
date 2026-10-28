/** Browser integration checks against an isolated deterministic runtime. Run after `deno task build`. */
import assert from "node:assert/strict";
import { extname, join, resolve } from "node:path";
import { Browser } from "../scripts/browser.ts";
import type {
  Bootstrap,
  ChatProfile,
  PendingRequest,
  ServerEvent,
  Thread,
  ThreadDetail,
  Turn,
} from "../src/shared/types.ts";

const now = Math.floor(Date.now() / 1000);
const fixture = (id: string, name: string, turns: Turn[]): Thread => ({
  id,
  name,
  preview: `Existing request for ${name}`,
  cwd: `/tmp/projects/${id}`,
  createdAt: now - 3600,
  updatedAt: now - (id === "alpha" ? 30 : 60),
  status: { type: "idle" },
  gitInfo: { branch: "main" },
  turns,
});
const history: Turn[] = Array.from({ length: 18 }, (_, index) => ({
  id: `history-${index}`,
  status: "completed",
  items: [
    {
      id: `question-${index}`,
      type: "userMessage",
      content: [{
        type: "text",
        text: `Existing request ${index + 1}: inspect the refresh lifecycle.`,
      }],
    },
    {
      id: `answer-${index}`,
      type: "agentMessage",
      text: `Historical answer ${
        index + 1
      }. The session state is preserved.\n\n- Reviewed token expiry handling.\n- Verified the refresh boundary.\n- Kept the existing session intact.`,
    },
  ],
}));
const threads: Record<string, Thread> = {
  alpha: fixture("alpha", "Authentication refresh", history),
  beta: fixture("beta", "Query planner cleanup", [{
    id: "beta-history",
    status: "completed",
    items: [{
      id: "beta-answer",
      type: "agentMessage",
      text: "Existing beta conversation is visible.",
    }],
  }]),
};
const profiles: Record<string, ChatProfile> = {
  alpha: { model: "model-a", effort: "high" },
  beta: { model: "model-a", effort: "low" },
};
const bootstrap: Bootstrap = {
  connection: { status: "ready", version: "test-runtime" },
  home: "/tmp/projects",
  account: { type: "chatgpt", email: "test@example.invalid", planType: "test" },
  models: ["a", "b"].map((suffix) => ({
    id: `model-${suffix}`,
    model: `model-${suffix}`,
    displayName: `Model ${suffix.toUpperCase()}`,
    description: "Browser test model",
    isDefault: suffix === "a",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh"].map((reasoningEffort) => ({
      reasoningEffort: reasoningEffort as "low" | "medium" | "high" | "xhigh",
      description: reasoningEffort,
    })),
  })),
};
const requests = new Map<string, PendingRequest>();
const received: { path: string; body: Record<string, unknown> }[] = [];
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const encoder = new TextEncoder();
function emit(event: ServerEvent) {
  for (const client of clients) {
    try {
      client.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    } catch {
      clients.delete(client);
    }
  }
}
function notification(method: string, params: Record<string, unknown>) {
  emit({ type: "notification", method, params });
}
function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}
const mime: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const dist = resolve("dist");
await Deno.stat(join(dist, "index.html"));
const abort = new AbortController();
const server = Deno.serve(
  { hostname: "127.0.0.1", port: 0, signal: abort.signal, onListen() {} },
  async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/events") {
      let active: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          active = controller;
          clients.add(controller);
          controller.enqueue(encoder.encode(": connected\n\n"));
        },
        cancel() {
          clients.delete(active);
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      });
    }
    if (path === "/api/bootstrap") return json(bootstrap);
    if (path === "/api/threads" && request.method === "GET") {
      return json({
        data: Object.values(threads),
        nextCursor: null,
      });
    }
    if (path === "/api/folders") {
      return json({
        path: "/tmp/projects",
        parent: "/tmp",
        directories: [{ name: "new-project", path: "/tmp/projects/new-project", git: true }],
        git: { root: "/tmp/projects", branch: "main" },
      });
    }
    if (path.startsWith("/api/") && request.method !== "GET") {
      const body = await request.json() as Record<string, unknown>;
      received.push({ path, body });
      if (path === "/api/folder-picker") return json({ path: "/tmp/projects/new-project" });
      if (path === "/api/threads") {
        const thread = fixture("gamma", String(body.title || "New conversation"), []);
        thread.cwd = String(body.cwd);
        threads.gamma = thread;
        profiles.gamma = {
          model: body.model as string || null,
          effort: body.effort as ChatProfile["effort"] || null,
        };
        return json({ thread });
      }
      const match = path.match(/^\/api\/threads\/([^/]+)\/(.+)$/);
      if (match) {
        const [, id, action] = match;
        if (action === "profile") {
          profiles[id] = body as unknown as ChatProfile;
          return json({ profile: profiles[id] });
        }
        if (action === "turns") {
          if (String(body.text).includes("simulate failure")) {
            return json({
              error: "This chat is busy in another Codex client. Try again when it finishes.",
              code: "thread_busy",
            }, 409);
          }
          const turn: Turn = {
            id: `new-turn-${id}`,
            status: "inProgress",
            items: [{
              id: `new-user-${id}`,
              type: "userMessage",
              content: [{ type: "text", text: String(body.text) }],
            }],
          };
          threads[id].turns.push(turn);
          threads[id].status = { type: "active" };
          setTimeout(() => {
            notification("turn/started", { threadId: id, turn });
            notification("item/agentMessage/delta", {
              threadId: id,
              turnId: turn.id,
              itemId: `new-answer-${id}`,
              delta: "Streamed verification passed.",
            });
            turn.items.push({
              id: `new-answer-${id}`,
              type: "agentMessage",
              text: "Streamed verification passed.",
            });
            turn.status = "completed";
            threads[id].status = { type: "idle" };
            notification("turn/completed", { threadId: id, turn });
          }, 150);
          return json({ turn });
        }
        return json({});
      }
      if (path.startsWith("/api/requests/")) {
        const id = path.split("/").at(-1)!;
        requests.delete(id);
        emit({ type: "requestResolved", id });
        return json({});
      }
      return json({ error: "Unknown mock endpoint" }, 404);
    }
    if (path.startsWith("/api/threads/")) {
      const id = path.split("/").at(-1)!;
      if (!threads[id]) return json({ error: "Unknown thread" }, 404);
      const detail: ThreadDetail = {
        thread: threads[id],
        profile: profiles[id],
        mode: "managed",
        requests: [...requests.values()].filter((entry) => entry.threadId === id),
      };
      return json(detail);
    }
    const file = join(dist, path === "/" ? "index.html" : path);
    try {
      return new Response(await Deno.readFile(file), {
        headers: { "content-type": mime[extname(file)] || "application/octet-stream" },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },
);

const testId = (id: string) => `[data-testid="${id}"]`;
const visible = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;
let browser: Browser | undefined;
try {
  browser = await Browser.launch();
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("composer-alpha"))
    }) && document.querySelector(${JSON.stringify(testId("composer-beta"))})`,
    "Existing chats did not open in separate columns",
  );
  await browser.waitFor(
    visible("Historical answer 18"),
    "Existing alpha transcript was not rendered",
  );
  await browser.waitFor(
    visible("Existing beta conversation is visible."),
    "Existing beta transcript was not rendered",
  );
  console.log("✓ Existing chats open in separate columns with their real fixture history");

  await browser.select(testId("model-select-alpha"), "model-b");
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("model-select-alpha"))
    })?.value === "model-b" && !document.querySelector(${
      JSON.stringify(testId("effort-select-alpha"))
    })?.disabled`,
    "Per-chat model update did not finish",
  );
  await browser.select(testId("effort-select-alpha"), "xhigh");
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("effort-select-alpha"))})?.value === "xhigh"`,
    "Thinking level update was not applied",
  );
  assert.equal(profiles.alpha.model, "model-b");
  assert.equal(profiles.alpha.effort, "xhigh");
  assert.equal(profiles.beta.model, "model-a");
  assert.equal(profiles.beta.effort, "low");
  await browser.fill(testId("composer-alpha"), "Independent alpha draft");
  await browser.fill(testId("composer-beta"), "Independent beta draft");
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("composer-alpha"))}).value`,
    ),
    "Independent alpha draft",
  );
  console.log("✓ Model, thinking level, and drafts remain independent per chat");

  const initialWidth = await browser.evaluate<number>(
    `document.querySelector('[data-testid="chat-pane-alpha"]').getBoundingClientRect().width`,
  );
  await browser.evaluate(
    `document.querySelector('[data-testid="chat-pane-alpha"] [role="separator"]').dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowRight",bubbles:true}))`,
  );
  await browser.waitFor(
    `document.querySelector('[data-testid="chat-pane-alpha"]').getBoundingClientRect().width > ${initialWidth}`,
    "Column resizing did not update its independent width",
  );
  console.log("✓ Columns resize independently with keyboard access");

  await browser.evaluate(
    `(() => { const scroll = document.querySelector('[data-testid="chat-pane-alpha"] .pane-transcript'); scroll.scrollTop = 0; scroll.dispatchEvent(new Event("scroll",{bubbles:true})); })()`,
  );
  notification("item/agentMessage/delta", {
    threadId: "alpha",
    turnId: "incoming-turn",
    itemId: "incoming-message",
    delta: "Live event while reading history.",
  });
  await browser.waitFor(
    visible("Live event while reading history."),
    "Live assistant output was not rendered",
  );
  await browser.waitFor(
    `!!document.querySelector('[data-testid="chat-pane-alpha"] .new-events-button')`,
    "New output indicator is missing while scrolled into history",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="chat-pane-alpha"] .pane-transcript').scrollTop`,
    ),
    0,
    "Live events must not yank a scrolled pane to the bottom",
  );
  console.log("✓ Streaming preserves scroll position and shows a new-activity affordance");

  const approval: PendingRequest = {
    id: "approval-beta",
    rpcId: 42,
    method: "item/commandExecution/requestApproval",
    threadId: "beta",
    createdAt: Date.now(),
    params: { threadId: "beta", command: "git status", reason: "Read repository status" },
  };
  requests.set(approval.id, approval);
  emit({ type: "request", request: approval });
  await browser.waitFor(
    `!!document.querySelector(${JSON.stringify(testId("request-accept-approval-beta"))})`,
    "Inline approval was not displayed",
  );
  await browser.click(testId("request-accept-approval-beta"));
  await browser.waitFor(
    `!document.querySelector(${JSON.stringify(testId("request-accept-approval-beta"))})`,
    "Resolved approval was not dismissed",
  );
  assert.equal(
    received.find((entry) => entry.path === "/api/requests/approval-beta")?.body.decision,
    "accept",
  );
  console.log("✓ Inline approval answers reach the runtime and clear the waiting state");

  await browser.fill(testId("composer-beta"), "simulate failure");
  await browser.click(testId("send-beta"));
  await browser.waitFor(
    visible("This chat is busy in another Codex client."),
    "Runtime ownership error was not surfaced",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("composer-beta"))}).value`,
    ),
    "simulate failure",
    "Failed sends must preserve drafts",
  );
  console.log("✓ Failed sends retain drafts and explain ownership conflicts");

  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("model-select-alpha"))})?.value === "model-b"`,
    "Saved pane or model selection was lost after reload",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("composer-alpha"))}).value`,
    ),
    "Independent alpha draft",
  );
  await browser.fill(testId("composer-alpha"), "Run verification");
  await browser.click(testId("send-alpha"));
  await browser.waitFor(
    visible("Streamed verification passed."),
    "Sending a message did not show the streamed response",
  );
  const sent = received.find((entry) => entry.path === "/api/threads/alpha/turns")!;
  assert.equal(sent.body.model, "model-b");
  assert.equal(sent.body.effort, "xhigh");
  console.log("✓ Reload restores panes and drafts; sends use the selected per-chat profile");

  await browser.click(testId("new-chat-button"));
  await browser.click(".native-picker");
  await browser.waitFor(
    'document.querySelector("#new-folder")?.value === "/tmp/projects/new-project"',
    "Folder selection did not reach the new-chat launcher",
  );
  await browser.fill("#new-title", "New workspace chat");
  await browser.select(testId("model-select-new-chat"), "model-b");
  await browser.select(testId("effort-select-new-chat"), "high");
  await browser.click(".start-chat-button");
  await browser.waitFor(
    `!!document.querySelector(${JSON.stringify(testId("chat-pane-gamma"))})`,
    "New folder-based chat did not open a column",
  );
  const created = received.find((entry) => entry.path === "/api/threads")!;
  assert.equal(created.body.cwd, "/tmp/projects/new-project");
  assert.equal(created.body.model, "model-b");
  assert.equal(created.body.effort, "high");
  console.log("✓ New chats retain the chosen folder, model, and thinking level");

  await browser.screenshot("/tmp/codices-browser-smoke.png");
  assert.deepEqual(browser.errors, [], "Browser should have no uncaught runtime errors");
  console.log("Browser smoke checks passed. Screenshot: /tmp/codices-browser-smoke.png");
} finally {
  await browser?.close();
  for (const controller of clients) {
    try {
      controller.close();
    } catch { /* Disconnected client. */ }
  }
  abort.abort();
  await server.finished;
}
