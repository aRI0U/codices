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
  delta: {
    ...fixture("delta", "Authentication audit", []),
    cwd: "/tmp/projects/alpha",
  },
  shadow: {
    ...fixture("shadow", "Separate alpha checkout", []),
    cwd: "/tmp/other/alpha",
  },
};
const profiles: Record<string, ChatProfile> = {
  alpha: { model: "model-a", effort: "high" },
  beta: { model: "model-a", effort: "low" },
  delta: { model: "model-a", effort: "medium" },
  shadow: { model: "model-b", effort: "high" },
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
let createdCount = 0;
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
      if (path === "/api/open-vscode") return json({ ok: true });
      if (path === "/api/threads") {
        const id = ++createdCount === 1 ? "gamma" : `gamma${createdCount}`;
        const thread = fixture(id, String(body.title || "New conversation"), []);
        thread.cwd = String(body.cwd);
        threads[id] = thread;
        profiles[id] = {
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

  const density = await browser.evaluate<{
    sidebar: number;
    toolbar: boolean;
    gap: number;
    dark: boolean;
    paneBackground: string;
  }>(`(() => ({
    sidebar: document.querySelector('.sidebar').getBoundingClientRect().width,
    toolbar: !!document.querySelector('.workspace-toolbar'),
    gap: parseFloat(getComputedStyle(document.querySelector('.panels-area')).columnGap) || 0,
    dark: document.documentElement.dataset.theme === 'dark',
    paneBackground: getComputedStyle(document.querySelector('.chat-pane')).backgroundColor
  }))()`);
  assert.ok(density.sidebar <= 220, `Sidebar should be compact; measured ${density.sidebar}px`);
  assert.equal(density.toolbar, false, "No global toolbar should consume chat space");
  assert.ok(density.gap <= 6, `Columns should sit close together; measured gap ${density.gap}px`);
  assert.ok(density.dark, "The default theme should be dark");
  assert.ok(
    Number(density.paneBackground.match(/\d+/)?.[0]) < 90,
    `Dark mode should style the actual chat surface: ${density.paneBackground}`,
  );
  assert.equal(received.filter((entry) => entry.path === "/api/open-vscode").length, 0);
  console.log("✓ Compact dark layout removes the top toolbar and keeps the sidebar narrow");

  const alphaHistoryGroup = '[data-testid="cwd-history-group"][data-cwd="/tmp/projects/alpha"]';
  const otherAlphaHistoryGroup = '[data-testid="cwd-history-group"][data-cwd="/tmp/other/alpha"]';
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(alphaHistoryGroup)}) && document.querySelector(${
      JSON.stringify(otherAlphaHistoryGroup)
    })`,
    "Folder groups must distinguish exact paths even when their names match",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${
        JSON.stringify(alphaHistoryGroup)
      }).querySelectorAll('[data-testid^="thread-entry-"]').length`,
    ),
    2,
    "Threads in the same working directory should share one history group",
  );
  const alphaToggle = '[data-testid="cwd-group-toggle"][data-cwd="/tmp/projects/alpha"]';
  await browser.click(alphaToggle);
  await browser.waitFor(
    `!document.querySelector(${
      JSON.stringify(testId("thread-entry-delta"))
    })?.getClientRects().length`,
    "Folder groups should collapse their chat list",
  );
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(alphaToggle)})`,
    "Folder groups did not reload",
  );
  assert.equal(
    await browser.evaluate(
      `!!document.querySelector(${
        JSON.stringify(testId("thread-entry-delta"))
      })?.getClientRects().length`,
    ),
    false,
    "Collapsed folder groups should stay collapsed after reload",
  );
  await browser.click(alphaToggle);
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("thread-entry-delta"))})`,
    "Folder group should expand again",
  );
  console.log("✓ Exact working directories group history and preserve collapsed groups");

  await browser.click('[aria-label="Toggle color theme"]');
  await browser.waitFor(
    'document.documentElement.dataset.theme === "light"',
    "Light theme toggle failed",
  );
  assert.ok(
    await browser.evaluate<number>(
      'Number(getComputedStyle(document.querySelector(".chat-pane")).backgroundColor.match(/\\d+/)?.[0])',
    ) > 150,
    "The light theme should update the actual chat surface",
  );
  await browser.screenshot("/tmp/codices-browser-light.png");
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    'document.documentElement.dataset.theme === "light"',
    "Theme preference was lost after reload",
  );
  await browser.click('[aria-label="Toggle color theme"]');
  await browser.waitFor(
    'document.documentElement.dataset.theme === "dark"',
    "Dark theme did not restore",
  );
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("model-select-alpha"))
    }) && document.querySelector(${JSON.stringify(testId("model-select-beta"))})`,
    "Saved chat columns did not restore after theme reload",
  );
  console.log("✓ Theme toggles between dark and light and persists across reloads");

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

  await browser.click(testId("thread-entry-delta"));
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("chat-pane-delta"))})`,
    "A second conversation in the same folder should open another pane",
  );
  const alphaWorkspace = '[data-testid="workspace-group"][data-cwd="/tmp/projects/alpha"]';
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${
        JSON.stringify(alphaWorkspace)
      }).querySelectorAll('.chat-pane').length`,
    ),
    2,
    "Open chats from the same directory should share a browser-style workspace group",
  );
  const adjacentGap = await browser.evaluate<number>(`(() => {
    const a = document.querySelector('[data-testid="chat-pane-alpha"]').getBoundingClientRect();
    const d = document.querySelector('[data-testid="chat-pane-delta"]').getBoundingClientRect();
    return d.left - a.right;
  })()`);
  assert.ok(
    adjacentGap >= 0 && adjacentGap <= 6,
    `Related chats should be nearly adjacent; gap ${adjacentGap}px`,
  );
  await browser.click(testId("thread-entry-shadow"));
  await browser.waitFor(
    'document.querySelector(\'[data-testid="workspace-group"][data-cwd="/tmp/other/alpha"]\')',
    "A folder with the same basename must form a separate open-chat group",
  );
  assert.equal(
    await browser.evaluate("document.querySelectorAll('[data-testid=\"workspace-group\"]').length"),
    3,
  );
  await browser.evaluate(
    'window.dispatchEvent(new KeyboardEvent("keydown", {key:"3", metaKey:true, bubbles:true}))',
  );
  await browser.waitFor(
    'document.activeElement?.id === "composer-beta"',
    "Chat shortcuts should follow the grouped visual column order",
  );
  assert.equal(received.filter((entry) => entry.path === "/api/open-vscode").length, 0);
  await browser.click(`${alphaWorkspace} [aria-label="Open in VS Code"]`);
  for (
    let attempt = 0;
    attempt < 100 && !received.some((entry) => entry.path === "/api/open-vscode");
    attempt++
  ) await new Promise((resolve) => setTimeout(resolve, 20));
  const openedEditor = received.filter((entry) => entry.path === "/api/open-vscode");
  assert.equal(openedEditor.length, 1, "VS Code should open only after the explicit button click");
  assert.equal(openedEditor[0].body.cwd, "/tmp/projects/alpha");
  console.log("✓ Open panes group by exact folder; VS Code opens only on explicit action");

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

  await browser.click('[data-testid="new-chat-in-folder"][data-cwd="/tmp/projects/alpha"]');
  await browser.waitFor(
    'document.querySelector("#new-folder")?.value === "/tmp/projects/alpha"',
    "Starting a chat in an existing folder should prefill that exact directory",
  );
  await browser.fill("#new-title", "Another chat in alpha");
  await browser.click(".start-chat-button");
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("chat-pane-gamma2"))})`,
    "New chat in an existing workspace did not open",
  );
  const createdInFolder = received.filter((entry) => entry.path === "/api/threads").at(-1)!;
  assert.equal(createdInFolder.body.cwd, "/tmp/projects/alpha");
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${
        JSON.stringify(alphaWorkspace)
      }).querySelectorAll('.chat-pane').length`,
    ),
    3,
    "The new chat should join the existing folder group",
  );
  assert.equal(
    received.filter((entry) => entry.path === "/api/open-vscode").length,
    1,
    "Creating chats must never launch an editor automatically",
  );
  console.log("✓ Folder-group shortcuts create chats in place without opening an editor");

  // Let the new-pane focus scroll settle before capturing the initial workspace edge.
  await browser.evaluate(`new Promise((resolve) => setTimeout(() => {
    document.querySelector('.panels-area').scrollTo({left: 0, behavior: 'instant'});
    requestAnimationFrame(resolve);
  }, 120))`);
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
