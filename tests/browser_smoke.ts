/** Browser integration checks against an isolated deterministic runtime. Run after `deno task build`. */
import assert from "node:assert/strict";
import { extname, join, resolve } from "node:path";
import { Browser } from "../scripts/browser.ts";
import type {
  BillingHistory,
  BillingHistoryDay,
  BillingSummary,
  Bootstrap,
  ChatProfile,
  PendingRequest,
  ServerEvent,
  Thread,
  ThreadDetail,
  ThreadTokenUsage,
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
history.at(-1)!.items.at(-1)!.text +=
  "\n\n[Open report](reports/result.html) and `reports/inline.html`. " +
  "Also inspect reports/bare.html or [Local file](file:///tmp/projects/alpha/file.html). " +
  "[Missing report](reports/missing.html). " +
  "[External report](https://example.invalid/report.html).\n\n```text\nreports/not-a-link.html\n```";
const tinyPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGNgaPj/n+FEyn8AEp0EqkKrMxMAAAAASUVORK5CYII=";
const tinyPng = Uint8Array.from(atob(tinyPngBase64), (character) => character.charCodeAt(0));
const svgPlot = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">' +
  '<defs><path id="plot-bar" d="M0 0h16v16H0z"/></defs>' +
  "<style>.plot-bar { fill: rgb(255,0,0); }</style>" +
  '<use href="#plot-bar" x="2" y="2" class="plot-bar"/></svg>';
history.at(-1)!.items.push(
  { id: "saved-image-view", type: "imageView", path: "plots/saved.png" },
  { id: "saved-svg-view", type: "imageView", path: "plots/vector.svg" },
  {
    id: "markdown-image-answer",
    type: "agentMessage",
    text: "Here is the saved plot:\n\n![Saved plot](plots/markdown.png)",
  },
  {
    id: "saved-user-image",
    type: "userMessage",
    content: [
      { type: "text", text: "Plot reference attached." },
      { type: "localImage", path: "plots/input.png" },
    ],
  },
  {
    id: "saved-tool-image",
    type: "mcpToolCall",
    server: "plot-test",
    tool: "render",
    status: "completed",
    result: {
      content: [
        { type: "text", text: "The plot finished rendering." },
        { type: "image", data: tinyPngBase64, mimeType: "image/png" },
      ],
    },
  },
  { id: "missing-image-view", type: "imageView", path: "plots/missing.png" },
);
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
const pendingPermissions = new Set<string>();
const bootstrap: Bootstrap = {
  capabilities: { approvalModes: true, billingHistory: true },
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
const usage: Record<string, ThreadTokenUsage> = {
  alpha: {
    total: {
      totalTokens: 14000,
      inputTokens: 12000,
      cachedInputTokens: 3000,
      cacheWriteInputTokens: 0,
      outputTokens: 2000,
      reasoningOutputTokens: 500,
    },
    last: {
      totalTokens: 5000,
      inputTokens: 4000,
      cachedInputTokens: 1000,
      cacheWriteInputTokens: 0,
      outputTokens: 1000,
      reasoningOutputTokens: 250,
    },
    modelContextWindow: 200000,
  },
  beta: {
    total: {
      totalTokens: 2200,
      inputTokens: 2000,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 50,
    },
    last: {
      totalTokens: 2200,
      inputTokens: 2000,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
      reasoningOutputTokens: 50,
    },
    modelContextWindow: 200000,
  },
};
const billingSummary: BillingSummary = {
  authType: "chatgpt",
  planType: "business",
  available: true,
  primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: now + 3600 },
  secondary: { usedPercent: 27, windowDurationMins: 10080, resetsAt: now + 86400 },
  credits: { hasCredits: true, unlimited: false, balance: "42.5" },
  individualLimit: null,
  ordinaryUsageAllowed: true,
};
const billingToday = new Date().toISOString().slice(0, 10);
const billingDate = (offset: number) => {
  const date = new Date(`${billingToday}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};
const billingDays: BillingHistoryDay[] = Array.from({ length: 35 }, (_, index) => ({
  date: billingDate(-index),
  tokens: (index + 1) * 1000,
  trackedCreditsMicros: index === 0 ? "250000" : index === 1 ? "0" : null,
}));
const billingHistory: BillingHistory = {
  fetchedAt: new Date().toISOString(),
  timeZone: "UTC",
  account: {
    ...billingSummary,
    accountId: "billing-fixture-a",
    spendUnit: "credits",
    individualLimit: {
      limit: "1000",
      used: "128.75000000001",
      remainingPercent: 87.125,
      resetsAt: now + 7 * 86400,
    },
  },
  tokenHistoryAvailable: true,
  lifetimeTokens: 1234567,
  usdQuote: {
    creditsMicros: "1000000",
    usdMicros: "70000",
    totalTokens: 10000,
    updatedAt: new Date().toISOString(),
  },
  days: billingDays,
  tracking: {
    available: true,
    startedAt: `${billingDate(-1)}T12:00:00Z`,
    lastObservedAt: new Date().toISOString(),
    gaps: 1,
  },
};
let billingHistoryRequests = 0;
let billingHistoryFailure = false;
let billingHistoryGate: Promise<void> | undefined;
let releaseBillingHistory: (() => void) | undefined;
const requests = new Map<string, PendingRequest>();
const received: { path: string; body: Record<string, unknown> }[] = [];
let createdCount = 0;
let turnCount = 0;
let hideHistory = false;
let rejectNextTurn = false;
let finishBeforeNextSteer = false;
let missingImageAvailable = false;
let streamedImageGate: Promise<void> | undefined;
let releaseStreamedImage: (() => void) | undefined;
let freshDetailGate: Promise<void> | undefined;
let releaseFreshDetails: (() => void) | undefined;
let freshDetailRequests = 0;
let freshDetailResponses = 0;
let freshProfileGate: Promise<void> | undefined;
let releaseFreshProfile: (() => void) | undefined;
let freshProfileRequests = 0;
const imageRequests: { threadId: string; itemId: string; index: string; retry: string }[] = [];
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
    const url = new URL(request.url);
    const path = url.pathname;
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
    if (path === "/api/billing") return json(billingSummary);
    if (path === "/api/billing/history") {
      billingHistoryRequests++;
      await billingHistoryGate;
      return billingHistoryFailure
        ? json({ error: "History temporarily unavailable" }, 503)
        : json(billingHistory);
    }
    const imageRequest = path.match(/^\/api\/threads\/([^/]+)\/images$/);
    if (request.method === "GET" && imageRequest) {
      const threadId = imageRequest[1];
      const itemId = url.searchParams.get("itemId") || "";
      const index = url.searchParams.get("index") || "";
      imageRequests.push({ threadId, itemId, index, retry: url.searchParams.get("retry") || "" });
      const item = threads[threadId]?.turns.flatMap((turn) => turn.items).find((item) =>
        item.id === itemId
      );
      if (!item || index !== "0" || (itemId === "missing-image-view" && !missingImageAvailable)) {
        return json({ error: "Image file was not found." }, 404);
      }
      if (itemId === "streamed-image-view") await streamedImageGate;
      return new Response(itemId === "saved-svg-view" ? svgPlot : tinyPng, {
        headers: {
          "content-type": itemId === "saved-svg-view" ? "image/svg+xml" : "image/png",
          "cache-control": "no-store",
          "content-security-policy":
            "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      });
    }
    const usageRequest = path.match(/^\/api\/threads\/([^/]+)\/usage$/);
    if (request.method === "GET" && usageRequest) {
      return json({
        tokenUsage: usage[usageRequest[1]] ?? null,
        billing: usageRequest[1] === "beta"
          ? { estimatedUsageCreditsMicros: "240000", estimatedUsageUsdMicros: "120000", groups: [] }
          : null,
      });
    }
    if (path === "/api/threads" && request.method === "GET") {
      return json({
        data: hideHistory ? [] : Object.values(threads),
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
      if (path === "/api/open-html") {
        return String(body.path).includes("missing.html")
          ? json({ error: "HTML file was not found." }, 404)
          : json({ ok: true });
      }
      if (path === "/api/threads") {
        const id = ++createdCount === 1 ? "gamma" : `gamma${createdCount}`;
        const thread = fixture(id, String(body.title || "New conversation"), []);
        thread.cwd = String(body.cwd);
        threads[id] = thread;
        const model = bootstrap.models.find((entry) => entry.model === body.model) ??
          bootstrap.models.find((entry) => entry.isDefault)!;
        profiles[id] = {
          model: model.model,
          effort: body.effort as ChatProfile["effort"] || model.defaultReasoningEffort,
          approvalMode: (body.approvalMode || "auto") as ChatProfile["approvalMode"],
        };
        return json({ thread, profile: profiles[id] });
      }
      const match = path.match(/^\/api\/threads\/([^/]+)\/(.+)$/);
      if (match) {
        const [, id, action] = match;
        if (action === "profile") {
          profiles[id] = {
            ...profiles[id],
            ...(Object.hasOwn(body, "model") ? { model: body.model as ChatProfile["model"] } : {}),
            ...(Object.hasOwn(body, "effort")
              ? { effort: body.effort as ChatProfile["effort"] }
              : {}),
            ...(Object.hasOwn(body, "approvalMode")
              ? { approvalMode: body.approvalMode as ChatProfile["approvalMode"] }
              : {}),
          };
          if (id === "gamma" && freshProfileGate) {
            freshProfileRequests++;
            await freshProfileGate;
          }
          const permissionUpdate = threads[id].status.type === "active" &&
              body.approvalMode === "full"
            ? "next-turn"
            : "applied";
          if (permissionUpdate === "next-turn") pendingPermissions.add(id);
          else pendingPermissions.delete(id);
          return json({
            profile: profiles[id],
            permissionUpdate,
          });
        }
        if (action === "steer") {
          const turn = threads[id].turns.at(-1);
          if (finishBeforeNextSteer && turn) {
            finishBeforeNextSteer = false;
            turn.status = "completed";
            threads[id].status = { type: "idle" };
            notification("turn/completed", { threadId: id, turn });
          }
          if (!turn || turn.status !== "inProgress" || turn.id !== body.turnId) {
            return json(
              { error: "The active turn has finished. Send again to start a new turn." },
              409,
            );
          }
          const item = {
            id: `steering-user-${turn.items.length}`,
            type: "userMessage",
            content: [{ type: "text", text: String(body.text) }],
          };
          turn.items.push(item);
          notification("item/completed", { threadId: id, turnId: turn.id, item });
          return json({ turnId: turn.id });
        }
        if (action === "turns") {
          if (rejectNextTurn || String(body.text).includes("simulate failure")) {
            rejectNextTurn = false;
            return json({
              error: "This chat is busy in another Codex client. Try again when it finishes.",
              code: "thread_busy",
            }, 409);
          }
          pendingPermissions.delete(id);
          const turn: Turn = {
            id: `new-turn-${id}-${++turnCount}`,
            status: "inProgress",
            items: [{
              id: `new-user-${id}-${turnCount}`,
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
              itemId: `new-answer-${turn.id}`,
              delta: "Streamed verification passed.",
            });
            turn.items.push({
              id: `new-answer-${turn.id}`,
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
        ...(pendingPermissions.has(id) ? { permissionUpdate: "next-turn" as const } : {}),
      };
      if (id === "gamma" && freshDetailGate) {
        freshDetailRequests++;
        await freshDetailGate;
        freshDetailResponses++;
      }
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
const inlineImage = (itemId: string) =>
  `[data-testid="chat-pane-alpha"] [data-testid="inline-image"][data-item-id="${itemId}"]`;
async function loadInlineImage(browser: Browser, itemId: string) {
  const selector = inlineImage(itemId);
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(selector)})`,
    `The saved or streamed image should render inline: ${itemId}`,
  );
  await browser.waitFor(
    `(() => {
      const preview = document.querySelector(${JSON.stringify(selector)});
      preview?.scrollIntoView({block: "center", behavior: "instant"});
      const image = preview?.querySelector('[data-testid="inline-image-preview"]');
      return image?.complete && image.naturalWidth > 0;
    })()`,
    `The browser should decode the actual inline image: ${itemId}`,
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(selector)}).closest('details:not([open])') === null`,
    ),
    true,
    "Plot previews should be visible without expanding a tool row",
  );
  return selector;
}
async function dragHeader(
  browser: Browser,
  sourceSelector: string,
  targetSelector: string,
  edge: "before" | "after",
) {
  await browser.evaluate(`(() => {
    const source = document.querySelector(${JSON.stringify(sourceSelector)});
    if (!source?.draggable) throw new Error("Missing draggable chat or folder header");
    source.scrollIntoView({block: "nearest", inline: "nearest", behavior: "instant"});
    const rect = source.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    window.__codicesTestDrag = {source, dataTransfer};
    source.dispatchEvent(new DragEvent("dragstart", {
      bubbles: true, cancelable: true, dataTransfer,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    }));
  })()`);
  await browser.evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(targetSelector)});
    if (!target) throw new Error("Missing header drop target");
    target.scrollIntoView({block: "nearest", inline: "nearest", behavior: "instant"});
    const rect = target.getBoundingClientRect();
    const options = {
      bubbles: true, cancelable: true,
      dataTransfer: window.__codicesTestDrag.dataTransfer,
      clientX: rect.left + rect.width * ${edge === "before" ? 0.25 : 0.75},
      clientY: rect.top + rect.height / 2,
    };
    target.dispatchEvent(new DragEvent("dragover", options));
    target.dispatchEvent(new DragEvent("drop", options));
  })()`);
  await browser.evaluate(`(() => {
    const {source, dataTransfer} = window.__codicesTestDrag;
    source.dispatchEvent(new DragEvent("dragend", {bubbles: true, dataTransfer}));
    delete window.__codicesTestDrag;
  })()`);
}
const paneOrder =
  `[...document.querySelectorAll('.chat-pane')].map((pane) => pane.id.slice('pane-'.length))`;
const orderIs = (order: string[]) =>
  `JSON.stringify(${paneOrder}) === ${JSON.stringify(JSON.stringify(order))}`;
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

  for (
    const itemId of [
      "saved-image-view",
      "saved-svg-view",
      "markdown-image-answer",
      "saved-user-image",
      "saved-tool-image",
    ]
  ) await loadInlineImage(browser, itemId);
  const vectorImage = await loadInlineImage(browser, "saved-svg-view");
  const plotPixel = await browser.evaluate<number[]>(`(() => {
    const image = document.querySelector(${
    JSON.stringify(`${vectorImage} [data-testid="inline-image-preview"]`)
  });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 20;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(10, 10, 1, 1).data];
  })()`);
  assert.deepEqual(
    plotPixel,
    [255, 0, 0, 255],
    "SVG plots should render inline styles and internal defs/use under the image security policy",
  );
  const markdownImage = await loadInlineImage(browser, "markdown-image-answer");
  const markdownPreview = `${markdownImage} [data-testid="inline-image-preview"]`;
  await browser.evaluate(
    `void (window.__codicesMarkdownImage = document.querySelector(${
      JSON.stringify(markdownPreview)
    }))`,
  );
  const markdownRequestsBeforeDelta = imageRequests.filter((request) =>
    request.itemId === "markdown-image-answer"
  ).length;
  const markdownDelta = "\n\nThe answer continues without reloading its plot.";
  const markdownTurn = threads.alpha.turns.at(-1)!;
  markdownTurn.items.find((item) => item.id === "markdown-image-answer")!.text += markdownDelta;
  notification("item/agentMessage/delta", {
    threadId: "alpha",
    turnId: markdownTurn.id,
    itemId: "markdown-image-answer",
    delta: markdownDelta,
  });
  await browser.waitFor(
    visible("The answer continues without reloading its plot."),
    "The Markdown image message should continue streaming text",
  );
  await browser.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
  assert.equal(
    await browser.evaluate(`(() => {
      const image = document.querySelector(${JSON.stringify(markdownPreview)});
      return image === window.__codicesMarkdownImage && image.naturalWidth > 0;
    })()`),
    true,
    "Streaming more text in an image message should preserve the decoded image DOM node",
  );
  assert.equal(
    imageRequests.filter((request) => request.itemId === "markdown-image-answer").length,
    markdownRequestsBeforeDelta,
    "Streaming more text should not refetch a previously decoded Markdown image",
  );
  await browser.evaluate("delete window.__codicesMarkdownImage");
  const savedImage = await loadInlineImage(browser, "saved-image-view");
  await browser.click(`${savedImage} button[aria-label^="Enlarge "]`);
  await browser.waitFor(
    `document.querySelector('[data-testid="image-viewer"][open]') && document.querySelector('[data-testid="image-viewer-image"]')?.naturalWidth > 0`,
    "Clicking an inline plot should open a larger in-app image viewer",
  );
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await browser.waitFor(
    `!document.querySelector('[data-testid="image-viewer"][open]')`,
    "Escape should close the enlarged image viewer",
  );
  const missingImage = inlineImage("missing-image-view");
  await browser.evaluate(
    `document.querySelector(${JSON.stringify(missingImage)}).scrollIntoView({block:"center"})`,
  );
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(missingImage)
    })?.innerText.includes('Image unavailable')`,
    "A missing plot should explain why no preview is available",
  );
  missingImageAvailable = true;
  await browser.click(`${missingImage} [aria-label="Retry image"]`);
  await loadInlineImage(browser, "missing-image-view");
  assert.ok(
    imageRequests.some((request) => request.itemId === "missing-image-view" && request.retry),
    "Retrying a missing image should perform a fresh request",
  );
  const imageTurn = threads.alpha.turns.at(-1)!;
  const streamedImage = {
    id: "streamed-image-view",
    type: "imageView",
    path: "plots/live.png",
  };
  streamedImageGate = new Promise((resolve) => {
    releaseStreamedImage = resolve;
  });
  await browser.evaluate(`(() => {
    const scroller = document.querySelector('[data-testid="chat-pane-alpha"] .pane-transcript');
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll'));
  })()`);
  imageTurn.items.push(streamedImage);
  notification("item/completed", {
    threadId: "alpha",
    turnId: imageTurn.id,
    item: streamedImage,
  });
  for (
    let attempt = 0;
    attempt < 100 && !imageRequests.some((request) => request.itemId === streamedImage.id);
    attempt++
  ) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    imageRequests.some((request) => request.itemId === streamedImage.id),
    "A streamed plot should start loading while the reader follows the latest output",
  );
  await browser.evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  const readingPosition = await browser.evaluate<number>(`(() => {
    const scroller = document.querySelector('[data-testid="chat-pane-alpha"] .pane-transcript');
    scroller.scrollTop = 80;
    scroller.dispatchEvent(new Event('scroll'));
    return scroller.scrollTop;
  })()`);
  releaseStreamedImage!();
  await browser.waitFor(
    `(() => { const image = document.querySelector(${
      JSON.stringify(`${inlineImage(streamedImage.id)} [data-testid="inline-image-preview"]`)
    }); return image?.complete && image.naturalWidth > 0; })()`,
    "The streamed image should finish decoding after the reader scrolls to earlier messages",
  );
  await browser.evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  assert.equal(
    await browser.evaluate<number>(
      `document.querySelector('[data-testid="chat-pane-alpha"] .pane-transcript').scrollTop`,
    ),
    readingPosition,
    "A plot finishing loading must not jump a reader away from earlier messages",
  );
  await loadInlineImage(browser, streamedImage.id);
  assert.ok(imageRequests.length >= 7, "Inline previews should request and decode image content");
  assert.ok(
    imageRequests.every((request) => request.threadId === "alpha" && request.index === "0"),
  );
  assert.equal(received.filter((entry) => entry.path === "/api/open-vscode").length, 0);
  assert.equal(received.filter((entry) => entry.path === "/api/open-html").length, 0);
  console.log("✓ Saved and streamed plots render inline, enlarge in-app, and retry missing files");

  assert.equal(
    received.filter((entry) => entry.path === "/api/open-html").length,
    0,
    "Reading a transcript must never open HTML files automatically",
  );
  for (
    const reference of [
      "reports/result.html",
      "reports/inline.html",
      "reports/bare.html",
      "file:///tmp/projects/alpha/file.html",
    ]
  ) {
    const link =
      `[data-testid="chat-pane-alpha"] [data-testid="local-html-link"][data-path="${reference}"]`;
    await browser.waitFor(
      `document.querySelector(${JSON.stringify(link)})`,
      `HTML reference should be clickable: ${reference}`,
    );
    await browser.click(link);
    for (
      let attempt = 0;
      attempt < 100 &&
      !received.some((entry) => entry.path === "/api/open-html" && entry.body.path === reference);
      attempt++
    ) await new Promise((resolve) => setTimeout(resolve, 20));
    const opened = received.find((entry) =>
      entry.path === "/api/open-html" && entry.body.path === reference
    );
    assert.equal(opened?.body.threadId, "alpha", "Local HTML opens relative to the matching chat");
  }
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="chat-pane-alpha"] a[href="https://example.invalid/report.html"]')?.target`,
    ),
    "_blank",
    "External HTML URLs should retain normal browser link behavior",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="local-html-link"][data-path="reports/not-a-link.html"]')`,
    ),
    null,
    "Fenced code must not turn sample HTML paths into open actions",
  );
  await browser.click(
    '[data-testid="chat-pane-alpha"] [data-testid="local-html-link"][data-path="reports/missing.html"]',
  );
  await browser.waitFor(
    visible("HTML file was not found."),
    "Failed HTML opens should show an actionable error",
  );
  assert.equal(received.filter((entry) => entry.path === "/api/open-html").length, 5);
  console.log("✓ Local HTML markdown, inline-code, and prose references open only when clicked");

  await browser.waitFor(
    `document.querySelector('[data-testid="usage-strip-alpha"]')?.innerText.includes('14K') && document.querySelector('[data-testid="usage-strip-beta"]')?.innerText.includes('$0.12')`,
    "Bottom usage strips should hydrate saved token usage and runtime-provided cost estimates",
  );
  await browser.click('[aria-label="Token usage for alpha"]');
  await browser.waitFor(
    `document.querySelector('[data-testid="usage-details-alpha"]')`,
    "Token breakdown did not open",
  );
  const tokenDetails = await browser.evaluate<string>(
    `document.querySelector('[data-testid="usage-details-alpha"]').innerText`,
  );
  for (const value of ["14,000", "12,000", "3,000", "2,000", "500", "5,000", "200,000"]) {
    assert.ok(tokenDetails.includes(value), `Token detail should show the reported count ${value}`);
  }
  for (
    const label of [
      "Total tokens",
      "Input",
      "Cached input",
      "Output",
      "Reasoning output",
      "Last request",
      "Context limit",
    ]
  ) {
    assert.ok(tokenDetails.includes(label), `Token detail should explain ${label}`);
  }
  await browser.click('[aria-label="Token usage for alpha"]');
  await browser.click('[aria-label="Billing for alpha"]');
  await browser.waitFor(
    `(() => { const text = document.querySelector('[data-testid="billing-details-alpha"]')?.innerText || ''; return text.includes('Cost not reported') && text.includes('ChatGPT Business') && text.includes('42.5'); })()`,
    "Missing billing estimates should remain explicitly unknown",
  );
  const accountDetails = await browser.evaluate<string>(
    `document.querySelector('[data-testid="billing-details-alpha"]').innerText`,
  );
  assert.ok(
    accountDetails.includes("ChatGPT Business"),
    "Billing should identify the actual account plan",
  );
  assert.ok(accountDetails.includes("42.5"), "Reported credit balance should be visible");
  assert.ok(
    !accountDetails.includes("$0.00"),
    "Unknown cost must not become a fabricated zero charge",
  );
  await browser.click('[aria-label="Billing for alpha"]');
  await browser.click('[aria-label="Billing for beta"]');
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-details-beta"]')?.innerText.includes('$0.12')`,
    "Billing detail should display the runtime's estimated USD amount",
  );
  await browser.click('[aria-label="Billing for beta"]');
  usage.alpha = {
    ...usage.alpha,
    total: {
      ...usage.alpha.total,
      totalTokens: 16000,
      inputTokens: 13500,
      outputTokens: 2500,
      reasoningOutputTokens: 700,
    },
    last: { ...usage.alpha.last, totalTokens: 6000, inputTokens: 4500, outputTokens: 1500 },
  };
  notification("thread/tokenUsage/updated", {
    threadId: "alpha",
    turnId: "usage-update",
    tokenUsage: usage.alpha,
  });
  await browser.waitFor(
    `document.querySelector('[data-testid="usage-strip-alpha"]')?.innerText.includes('16K')`,
    "Live token notifications should update the matching chat's bottom strip",
  );
  assert.ok(
    !(await browser.evaluate<string>(
      `document.querySelector('[data-testid="usage-strip-alpha"]').innerText`,
    )).includes("30K"),
    "Cumulative usage snapshots must replace previous totals, not add them again",
  );
  console.log(
    "✓ Bottom usage shows token breakdowns, honest billing estimates, and live cumulative updates",
  );

  assert.equal(billingHistoryRequests, 0, "Account history should load only when requested");
  const draftBeforeBilling = await browser.evaluate<string>(
    `document.querySelector('[data-testid="composer-alpha"]').value`,
  );
  await browser.fill(testId("composer-alpha"), "Keep this draft while checking billing.");
  const layoutBeforeBilling = await browser.evaluate(
    `[...document.querySelectorAll('.chat-pane')].map(pane => ({id: pane.id, width: pane.getBoundingClientRect().width}))`,
  );
  const mutationsBeforeBilling = received.length;
  await browser.evaluate(`document.querySelector('[data-testid="open-billing"]').focus()`);
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history"][open]') && document.querySelectorAll('[data-testid="billing-history-row"]').length === 30`,
    "The sidebar should open a modal with thirty days of billing history",
  );
  assert.equal(billingHistoryRequests, 1);
  const weekDays = ((new Date(`${billingToday}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const monthDays = Number(billingToday.slice(-2));
  for (
    const [summary, expected] of [
      ["today", 1000],
      ["this-week", weekDays * (weekDays + 1) / 2 * 1000],
      ["this-month", monthDays * (monthDays + 1) / 2 * 1000],
    ] as const
  ) {
    assert.equal(
      await browser.evaluate(
        `document.querySelector('[data-testid="billing-summary-${summary}"] strong').innerText`,
      ),
      expected.toLocaleString("en"),
      `The ${summary} summary should aggregate the account's dated buckets`,
    );
  }
  const historyText = await browser.evaluate<string>(
    `document.querySelector('[data-testid="billing-history"]').innerText`,
  );
  for (const label of ["128.75 credits used", "87.1%", "1,234,567", "UTC", "Monday"]) {
    assert.ok(historyText.includes(label), `Billing history should explain ${label}`);
  }
  assert.ok(
    historyText.includes("estimate"),
    "Dollar conversions should be labeled as estimates",
  );
  assert.ok(
    (await browser.evaluate<string>(
      `document.querySelector('[data-testid="billing-usd-today"]').innerText`,
    )).includes("$0.02"),
    "Native USD/credit quotes should convert tracked credits automatically",
  );
  assert.ok(
    historyText.includes("$9.01"),
    "The billing-period counter should also display its native-derived USD estimate",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-history-row"][data-date="${
        billingDate(-1)
      }"] td:nth-of-type(2)').innerText`,
    ),
    "0",
    "A reported zero credit change is different from an unreported amount",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-history-row"][data-date="${
        billingDate(-2)
      }"] td:nth-of-type(2)').innerText`,
    ),
    "Not reported",
    "Days before credit tracking must remain unknown",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-history-row"][data-date="${
        billingDate(-1)
      }"] [data-testid="billing-usd-value"]').innerText`,
    ),
    "$0.00",
    "A known zero must convert to zero dollars",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-history-row"][data-date="${
        billingDate(-2)
      }"] [data-testid="billing-usd-value"]').innerText`,
    ),
    "Not reported",
    "Native credit conversion must not invent money for days without credit history",
  );
  await browser.select(testId("billing-usd-conversion"), "tokens");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history-row"][data-date="${
      billingDate(-2)
    }"] [data-testid="billing-usd-value"]').innerText === '$0.02'`,
    "The optional blended token estimate should cover older token-only dates",
  );
  assert.ok(
    (await browser.evaluate<string>(
      `document.querySelector('[data-testid="billing-history"]').innerText`,
    )).toLowerCase().includes("blended"),
    "Token conversion should explain its approximate blended-rate basis",
  );
  await browser.select(testId("billing-usd-conversion"), "credits");
  await browser.select(testId("billing-history-period"), "7");
  await browser.waitFor(
    `document.querySelectorAll('[data-testid="billing-history-row"]').length === 7`,
    "The seven-day range should show exactly seven dated buckets",
  );
  assert.deepEqual(
    await browser.evaluate(
      `[...document.querySelectorAll('[data-testid="billing-history-row"]')].map(row => row.dataset.date)`,
    ),
    Array.from({ length: 7 }, (_, index) => billingDate(-index)),
    "The daily table should be newest first without adding an extra boundary day",
  );
  await browser.select(testId("billing-history-group"), "weekly");
  await browser.waitFor(
    `document.querySelector('.billing-history-table thead').innerText.includes('Week') && document.querySelectorAll('[data-testid="billing-history-row"]').length === ${
      weekDays === 7 ? 1 : 2
    }`,
    "Weekly grouping should respect calendar Mondays within the selected range",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-history-row"] td').innerText`,
    ),
    (weekDays * (weekDays + 1) / 2 * 1000).toLocaleString("en"),
    "The current weekly row should match the current-week summary",
  );
  await browser.select(testId("billing-history-metric"), "credits");
  await browser.waitFor(
    `document.querySelector('[aria-label="Weekly tracked credit usage chart"]')`,
    "The chart should switch to the selected credit metric",
  );
  if (
    !(await browser.evaluate<boolean>(
      `document.querySelector('.billing-chart-column:last-child').getAttribute('aria-pressed') === 'true'`,
    ))
  ) await browser.click(".billing-chart-column:last-child");
  await browser.waitFor(
    `document.querySelector('.billing-chart-caption').innerText.includes('0.25 tracked credits')`,
    "Selecting a chart bar should expose its exact tracked credit amount",
  );
  await browser.select(testId("billing-history-metric"), "usd");
  await browser.waitFor(
    `document.querySelector('.billing-chart').getAttribute('aria-label').includes('USD')`,
    "The chart should switch to estimated US dollars",
  );
  if (
    !(await browser.evaluate<boolean>(
      `document.querySelector('.billing-chart-column:last-child').getAttribute('aria-pressed') === 'true'`,
    ))
  ) await browser.click(".billing-chart-column:last-child");
  await browser.waitFor(
    `document.querySelector('.billing-chart-caption').innerText.includes('$0.02')`,
    "The selected USD bar should display the converted weekly credit total",
  );
  await browser.select(testId("billing-history-group"), "daily");
  await browser.select(testId("billing-history-period"), "90");
  await browser.waitFor(
    `document.querySelectorAll('[data-testid="billing-history-row"]').length === 90`,
    "The ninety-day range should retain days without reported history",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-history-row"]:last-child td').innerText`,
    ),
    "Not reported",
    "Missing token history must not be fabricated as zero usage",
  );
  assert.equal(
    billingHistoryRequests,
    1,
    "Grouping and chart filters should use the same snapshot",
  );
  await browser.select(testId("billing-history-period"), "30");
  await browser.select(testId("billing-history-metric"), "tokens");
  await browser.screenshot("/tmp/codices-billing-history-smoke.png");
  billingHistoryFailure = true;
  await browser.click('[aria-label="Refresh billing history"]');
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history"] [role="alert"]')?.innerText.includes('History temporarily unavailable')`,
    "A failed history refresh should provide a visible retry action",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-summary-today"] strong').innerText`,
    ),
    "1,000",
    "A failed refresh should preserve the last successful billing snapshot",
  );
  billingHistoryFailure = false;
  await browser.click('[data-testid="billing-history"] [role="alert"] button');
  await browser.waitFor(
    `!document.querySelector('[data-testid="billing-history"] [role="alert"]') && !document.querySelector('[aria-label="Refresh billing history"]').disabled`,
    "Retry should replace the error with a successful history response",
  );
  assert.equal(billingHistoryRequests, 3, "Refresh and retry should each request fresh history");
  await browser.evaluate(
    `document.querySelector('[aria-label="Close billing history"]').focus()`,
  );
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
    modifiers: 8,
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
    modifiers: 8,
  });
  assert.equal(
    await browser.evaluate(`document.activeElement?.getAttribute('aria-label')`),
    "Refresh billing history",
    "Shift+Tab should move focus from Close to Refresh inside billing history",
  );
  assert.equal(
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="open-billing"]').focus();
      return document.activeElement?.getAttribute('aria-label');
    })()`),
    "Refresh billing history",
    "The open modal should prevent background controls from taking focus",
  );
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await browser.waitFor(
    `!document.querySelector('[data-testid="billing-history"]') && document.activeElement?.dataset.testid === 'open-billing'`,
    "Escape should close billing history and return focus to its sidebar button",
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="composer-alpha"]').value`),
    "Keep this draft while checking billing.",
  );
  assert.deepEqual(
    await browser.evaluate(
      `[...document.querySelectorAll('.chat-pane')].map(pane => ({id: pane.id, width: pane.getBoundingClientRect().width}))`,
    ),
    layoutBeforeBilling,
    "Opening billing must preserve chat pane order and widths",
  );
  assert.equal(received.length, mutationsBeforeBilling, "Reading billing must not mutate chats");
  await browser.fill(testId("composer-alpha"), draftBeforeBilling);
  await browser.click('[aria-label="Toggle color theme"]');
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 400,
    height: 780,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await browser.evaluate(`document.querySelector('[data-testid="open-billing"]').focus()`);
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history"][open]') && document.documentElement.dataset.theme === 'light'`,
    "Billing history should reopen in light mode at a narrow viewport",
  );
  assert.equal(
    billingHistoryRequests,
    3,
    "Quickly reopening billing should reuse its cached snapshot",
  );
  assert.equal(
    await browser.evaluate(`(() => {
      const modal = document.querySelector('[data-testid="billing-history"]');
      return modal.getBoundingClientRect().right <= innerWidth && modal.getBoundingClientRect().left >= 0 && modal.scrollWidth <= modal.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
    })()`),
    true,
    "The billing panel should fit a 400px viewport without horizontal overflow",
  );
  await browser.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 2,
    y: 2,
    button: "left",
    clickCount: 1,
  });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: 2,
    y: 2,
    button: "left",
    clickCount: 1,
  });
  await browser.waitFor(
    `!document.querySelector('[data-testid="billing-history"]')`,
    "Clicking the backdrop should close billing history",
  );
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await browser.click('[aria-label="Toggle color theme"]');
  console.log(
    "✓ Sidebar billing history aggregates calendar usage, handles gaps and errors, and preserves chats",
  );

  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-summary-today"] strong')?.innerText === '1,000'`,
    "Reopening billing should initially recover the current account snapshot",
  );
  const requestsBeforeAccountChange = billingHistoryRequests;
  const billingAccountLimit = billingHistory.account.individualLimit!;
  billingHistory.days[0].tokens = 9000;
  billingAccountLimit.used = "256.5";
  notification("account/updated", { authMode: "chatgpt", planType: "business" });
  await browser.waitFor(
    `!document.querySelector('[data-testid="billing-history"]')`,
    "An account change should immediately close visible billing from the prior account",
  );
  billingHistoryGate = new Promise((resolve) => {
    releaseBillingHistory = resolve;
  });
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history"][open]') && document.querySelector('[data-testid="billing-history"] [role="status"]')?.innerText.includes('Loading')`,
    "Reopening after an account change should wait for a new snapshot",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector('[data-testid="billing-summary-today"]')`,
    ),
    null,
    "A previous account's cached summary must never flash while the new account loads",
  );
  releaseBillingHistory!();
  billingHistoryGate = undefined;
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-summary-today"] strong')?.innerText === '9,000' && document.querySelector('[data-testid="billing-account-spending"]').innerText.includes('256.5 credits used')`,
    "The reopened panel should display the newly fetched account usage",
  );
  assert.equal(billingHistoryRequests, requestsBeforeAccountChange + 1);
  await browser.click('[aria-label="Close billing history"]');
  billingHistory.days[0].tokens = 1000;
  billingAccountLimit.used = "128.75";
  await browser.evaluate(
    `void (window.__codicesBillingAccountChanged = new Promise(resolve => globalThis.addEventListener('codices:account-changed', () => resolve(), {once: true})))`,
  );
  notification("account/updated", { authMode: "chatgpt", planType: "business" });
  await browser.evaluate("window.__codicesBillingAccountChanged");
  await browser.evaluate("delete window.__codicesBillingAccountChanged");
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-summary-today"] strong')?.innerText === '1,000' && document.querySelector('[data-testid="billing-account-spending"]').innerText.includes('128.75 credits used')`,
    "Changing accounts while billing is closed should also discard its cached snapshot",
  );
  assert.equal(billingHistoryRequests, requestsBeforeAccountChange + 2);
  await browser.click('[aria-label="Close billing history"]');
  assert.equal(
    received.length,
    mutationsBeforeBilling,
    "Account billing refreshes must not run chats",
  );
  console.log("✓ Account changes close billing and discard visible and closed cached snapshots");

  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]')?.innerText.includes('$0.02')`,
    "The native conversion should remain available after refreshing account history",
  );
  await browser.evaluate(
    `document.querySelector('[data-testid="billing-usd-rate-settings"]').open = true`,
  );
  await browser.fill(testId("billing-usd-rate"), "0.04");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]').innerText.includes('$0.01') && document.querySelector('[data-testid="billing-period-usd"]').innerText.includes('$5.15')`,
    "A manual per-credit rate should update daily and billing-period estimates immediately",
  );
  await browser.select(testId("billing-usd-conversion"), "tokens");
  await browser.fill(testId("billing-usd-rate"), "14");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history-row"][data-date="${
      billingDate(-2)
    }"] [data-testid="billing-usd-value"]').innerText.includes('$0.04')`,
    "A manual blended token rate should also estimate older token-only dates",
  );
  await browser.click(testId("billing-usd-auto"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-history-row"][data-date="${
      billingDate(-2)
    }"] [data-testid="billing-usd-value"]').innerText.includes('$0.02')`,
    "Returning to automatic token pricing should restore the native blended quote",
  );
  await browser.select(testId("billing-usd-conversion"), "credits");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-rate"]').value === '0.04'`,
    "Credit and token conversion overrides should stay independent",
  );
  await browser.click('[aria-label="Close billing history"]');
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector('[data-testid="open-billing"]') && document.querySelectorAll('.chat-pane').length === 2`,
    "The existing workspace should reload before checking saved USD settings",
  );
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]')?.innerText.includes('$0.01')`,
    "The workspace-specific USD conversion should survive a full reload",
  );

  const nativeUsdQuote = billingHistory.usdQuote;
  billingHistory.usdQuote = null;
  billingHistory.account.accountId = "billing-fixture-b";
  notification("account/updated", { authMode: "chatgpt", planType: "business" });
  await browser.waitFor(
    `!document.querySelector('[data-testid="billing-history"]')`,
    "Switching workspaces should dismiss the previous conversion settings",
  );
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]')?.innerText.includes('Not reported')`,
    "An account without a native quote must not inherit a different workspace's custom rate",
  );
  await browser.evaluate(
    `document.querySelector('[data-testid="billing-usd-rate-settings"]').open = true`,
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="billing-usd-rate"]').value`),
    "",
  );
  await browser.fill(testId("billing-usd-rate"), "0.04");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]').innerText.includes('$0.01')`,
    "An explicit custom rate should work even when a native quote is unavailable",
  );
  await browser.fill(testId("billing-usd-rate"), "-1");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]').innerText.includes('Not reported')`,
    "Invalid conversion input must never become zero or a stale dollar estimate",
  );
  await browser.fill(testId("billing-usd-rate"), "0");
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]').innerText.includes('$0.00')`,
    "An explicit zero-dollar rate remains different from an unavailable rate",
  );
  await browser.click(testId("billing-usd-auto"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]').innerText.includes('Not reported')`,
    "Automatic pricing should remain unavailable when the account returned no quote",
  );
  billingHistory.usdQuote = nativeUsdQuote;
  billingHistory.account.accountId = "billing-fixture-a";
  notification("account/updated", { authMode: "chatgpt", planType: "business" });
  await browser.waitFor(
    `!document.querySelector('[data-testid="billing-history"]')`,
    "Restoring the original workspace should clear the other account's billing snapshot",
  );
  await browser.click(testId("open-billing"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]')?.innerText.includes('$0.01')`,
    "Returning to the original workspace should restore its saved custom rate",
  );
  await browser.evaluate(
    `document.querySelector('[data-testid="billing-usd-rate-settings"]').open = true`,
  );
  await browser.click(testId("billing-usd-auto"));
  await browser.waitFor(
    `document.querySelector('[data-testid="billing-usd-today"]').innerText.includes('$0.02')`,
    "Automatic native pricing should be restored before subsequent chat checks",
  );
  await browser.click('[aria-label="Close billing history"]');
  assert.equal(received.length, mutationsBeforeBilling, "Dollar conversions must not run chats");
  console.log(
    "✓ Native USD quotes, optional blended token estimates, custom rates, and account isolation work without model requests",
  );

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

  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("approval-select-alpha"))})`,
    "Each chat should expose an approval-mode selector",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("approval-select-alpha"))}).value`,
    ),
    "",
    "Legacy chats should retain their existing permissions until explicitly changed",
  );
  for (const mode of ["ask", "auto"]) {
    await browser.select(testId("approval-select-alpha"), mode);
    await browser.waitFor(
      `document.querySelector(${JSON.stringify(testId("approval-select-alpha"))})?.value === ${
        JSON.stringify(mode)
      } && !document.querySelector(${JSON.stringify(testId("approval-select-alpha"))})?.disabled`,
      `Approval mode should save independently: ${mode}`,
    );
  }
  assert.equal(profiles.alpha.approvalMode, "auto");
  assert.equal(
    profiles.beta.approvalMode,
    undefined,
    "Changing one chat must not alter another's permissions",
  );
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
  assert.equal(
    profiles.alpha.approvalMode,
    "auto",
    "Model and thinking changes must preserve approval mode",
  );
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

  const approvalTurn: Turn = { id: "approval-mode-turn-beta", status: "inProgress", items: [] };
  threads.beta.turns.push(approvalTurn);
  threads.beta.status = { type: "active" };
  notification("turn/started", { threadId: "beta", turn: approvalTurn });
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
  const answersBeforeModeChange = received.filter((entry) =>
    entry.path.startsWith("/api/requests/")
  ).length;
  await browser.select(testId("approval-select-beta"), "auto");
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("approval-select-beta"))
    })?.value === "auto" && !document.querySelector(${
      JSON.stringify(testId("approval-select-beta"))
    })?.disabled`,
    "Approval mode should be changeable while a chat is working",
  );
  assert.equal(
    received.filter((entry) => entry.path.startsWith("/api/requests/")).length,
    answersBeforeModeChange,
    "Selecting automatic review must not simulate approval by accepting a pending card",
  );
  assert.ok(requests.has(approval.id), "The runtime must retain control over pending approvals");
  await browser.select(testId("approval-select-beta"), "full");
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("permission-notice-beta"))
    })?.innerText === 'Approval mode applies to the next turn.'`,
    "A mode change pending the next turn must be labeled honestly",
  );
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("approval-select-beta"))
    })?.value === "full" && document.querySelector(${
      JSON.stringify(testId("permission-notice-beta"))
    })?.innerText === 'Approval mode applies to the next turn.'`,
    "Reopening the app must preserve both the selected mode and its pending-turn notice",
  );
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("request-accept-approval-beta"))})`,
    "An unresolved approval should remain visible after reopening the app",
  );
  assert.equal(
    received.filter((entry) => entry.path.startsWith("/api/requests/")).length,
    answersBeforeModeChange,
    "Reopening a pending permission change must not approve a runtime request",
  );
  assert.ok(pendingPermissions.has("beta"));
  assert.ok(requests.has(approval.id));
  await browser.select(testId("approval-select-beta"), "auto");
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("approval-select-beta"))
    })?.value === "auto" && !document.querySelector(${
      JSON.stringify(testId("permission-notice-beta"))
    })`,
    "An applied mode change should clear the pending-turn notice",
  );
  assert.equal(
    received.filter((entry) => entry.path.startsWith("/api/requests/")).length,
    answersBeforeModeChange,
  );
  const approvalButton = JSON.stringify(testId("request-accept-approval-beta"));
  const approvalShortcut =
    'document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:"A", ctrlKey:true, shiftKey:true, bubbles:true, cancelable:true}))';
  await browser.evaluate(`
    document.querySelector('[data-testid="chat-pane-beta"]')
      .dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
  `);
  await browser.waitFor(
    `document.querySelector('[data-testid="chat-pane-beta"]').classList.contains('focused')`,
    "The chat with a pending approval should be selected",
  );
  await browser.evaluate(`document.querySelector('[data-testid="composer-beta"]').focus()`);
  assert.equal(await browser.evaluate("document.activeElement?.id"), "composer-beta");
  assert.equal(
    await browser.evaluate(approvalShortcut),
    true,
    "The composer must not accept approval shortcuts",
  );
  await browser.evaluate("document.activeElement.blur()");
  await browser.click('button[aria-label="Keyboard shortcuts"]');
  await browser.waitFor(
    `document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')`,
    "The shortcuts dialog should open over the chat with a pending request",
  );
  assert.equal(
    await browser.evaluate(approvalShortcut),
    true,
    "A modal must block approval shortcuts behind it",
  );
  await browser.click('button[aria-label="Close shortcuts"]');
  await browser.waitFor(
    `!document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')`,
    "The shortcuts dialog should close",
  );
  await browser.evaluate(
    `document.querySelector(${approvalButton}).style.transform = 'translateX(100vw)'`,
  );
  assert.equal(
    await browser.evaluate(approvalShortcut),
    true,
    "An offscreen control must not accept a shortcut",
  );
  await browser.evaluate(`(() => {
    const button = document.querySelector(${approvalButton});
    button.style.removeProperty('transform');
    button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  })()`);
  assert.equal(
    await browser.evaluate(approvalShortcut),
    false,
    "A visible control should handle its shortcut",
  );
  await browser.waitFor(
    `!document.querySelector(${approvalButton})`,
    "Resolved approval was not dismissed",
  );
  assert.equal(
    received.find((entry) => entry.path === "/api/requests/approval-beta")?.body.decision,
    "accept",
  );
  approvalTurn.status = "completed";
  threads.beta.status = { type: "idle" };
  notification("turn/completed", { threadId: "beta", turn: approvalTurn });
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("send-beta"))
    })?.getAttribute('aria-label') === 'Send message'`,
    "Completing the approval fixture should restore ordinary sending",
  );
  console.log("✓ Approval modes save per chat without auto-clicking pending requests");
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
      `document.querySelector(${JSON.stringify(testId("approval-select-alpha"))}).value`,
    ),
    "auto",
    "The saved approval mode should survive reopening the app",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("composer-alpha"))}).value`,
    ),
    "Independent alpha draft",
  );
  assert.deepEqual(
    await browser.evaluate(`(() => {
      const composer = document.querySelector('[data-testid="composer-alpha"]');
      return {
        spellcheck: composer.spellcheck,
        autocorrect: composer.getAttribute("autocorrect"),
        autocapitalize: composer.getAttribute("autocapitalize"),
        autocomplete: composer.getAttribute("autocomplete"),
      };
    })()`),
    { spellcheck: false, autocorrect: "off", autocapitalize: "off", autocomplete: "off" },
    "Chat typing should disable browser spelling corrections and suggestions",
  );
  await browser.fill(testId("composer-alpha"), "Run");
  const sendsBefore = received.filter((entry) => entry.path === "/api/threads/alpha/turns").length;
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    modifiers: 8,
    text: "\r",
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    modifiers: 8,
  });
  await browser.send("Input.insertText", { text: "verification" });
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("composer-alpha"))}).value`,
    ),
    "Run\nverification",
    "Shift+Enter should insert a newline in the draft",
  );
  await browser.evaluate(
    `document.querySelector('[data-testid="composer-alpha"]').dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", code:"Enter", isComposing:true, bubbles:true, cancelable:true}))`,
  );
  await browser.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").length,
    sendsBefore,
    "Shift+Enter and Enter during IME composition must not send a message",
  );
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await browser.waitFor(
    visible("Streamed verification passed."),
    "Sending a message did not show the streamed response",
  );
  const sent = received.find((entry) => entry.path === "/api/threads/alpha/turns")!;
  assert.equal(sent.body.text, "Run\nverification");
  assert.equal(sent.body.model, "model-b");
  assert.equal(sent.body.effort, "xhigh");
  assert.equal(sent.body.approvalMode, "auto", "New turns should carry the saved approval choice");
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").length,
    sendsBefore + 1,
    "Enter should send exactly one message",
  );
  console.log("✓ Enter sends; Shift+Enter adds a line; IME and browser corrections stay safe");
  await browser.waitFor(
    `document.querySelector('[data-testid="usage-strip-alpha"]')?.innerText.includes('16K')`,
    "Reload should recover persisted token usage without double counting",
  );
  console.log("✓ Reload restores panes and drafts; sends use the selected per-chat profile");

  const activeTurn: Turn = {
    id: "steering-active-alpha",
    status: "inProgress",
    items: [{
      id: "steering-answer",
      type: "agentMessage",
      text: "Working on the current request.",
    }],
  };
  threads.alpha.turns.push(activeTurn);
  threads.alpha.status = { type: "active" };
  notification("turn/started", { threadId: "alpha", turn: activeTurn });
  await browser.waitFor(
    `document.querySelector('[data-testid="send-alpha"]')?.getAttribute('aria-label') === 'Steer Codex' && document.querySelector('[data-testid="chat-pane-alpha"] [aria-label="Stop Codex"]')`,
    "Working chats should offer both steering and Stop",
  );
  const startsBeforeSteer =
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").length;
  const turnsBeforeSteer = threads.alpha.turns.length;
  await browser.fill(testId("composer-alpha"), "Focus on the failing tests first.");
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await browser.waitFor(
    `document.querySelector('[data-testid="composer-alpha"]')?.value === '' && document.querySelector('[data-testid="chat-pane-alpha"] .pane-transcript')?.innerText.includes('Focus on the failing tests first.')`,
    "Steering should clear the accepted draft and show its message in the active transcript",
  );
  const steering = received.filter((entry) => entry.path === "/api/threads/alpha/steer");
  assert.equal(steering.length, 1, "Enter should steer exactly once while Codex is working");
  assert.deepEqual(steering[0].body, {
    text: "Focus on the failing tests first.",
    turnId: activeTurn.id,
  });
  assert.equal(
    threads.alpha.turns.length,
    turnsBeforeSteer,
    "Steering stays inside the active turn",
  );
  assert.equal(activeTurn.status, "inProgress", "Steering must keep the current work running");
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").length,
    startsBeforeSteer,
    "Steering must not start another turn",
  );
  assert.equal(received.filter((entry) => entry.path.endsWith("/interrupt")).length, 0);
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="composer-beta"]').value`),
    "simulate failure",
    "Steering one chat must preserve another chat's draft",
  );

  finishBeforeNextSteer = true;
  await browser.fill(testId("composer-alpha"), "Retain this guidance if the turn finishes.");
  await browser.click(testId("send-alpha"));
  await browser.waitFor(
    visible("The active turn has finished. Send again to start a new turn."),
    "A turn finishing before steering is accepted should show a useful error",
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="composer-alpha"]').value`),
    "Retain this guidance if the turn finishes.",
    "Rejected steering must preserve the unsent draft",
  );
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").length,
    startsBeforeSteer,
    "Rejected steering must not silently start another turn",
  );
  await browser.waitFor(
    `document.querySelector('[data-testid="send-alpha"]')?.getAttribute('aria-label') === 'Send message'`,
    "Completed work should restore ordinary sending",
  );
  await browser.click(testId("send-alpha"));
  await browser.waitFor(
    `document.querySelector('[data-testid="composer-alpha"]')?.value === ''`,
    "A retained steering draft should be sendable as the next turn after completion",
  );
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").length,
    startsBeforeSteer + 1,
  );
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/alpha/turns").at(-1)!.body.text,
    "Retain this guidance if the turn finishes.",
  );
  console.log(
    "✓ Enter steers active work; Stop stays available; rejected steering preserves drafts",
  );

  await browser.click(testId("thread-entry-delta"));
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("chat-pane-delta"))})`,
    "A second conversation in the same folder should open another pane",
  );
  await browser.waitFor(
    `document.querySelector('[data-testid="usage-strip-delta"]')`,
    "New columns should retain a compact usage strip even when counts are unavailable",
  );
  assert.ok(
    !(await browser.evaluate<string>(
      `document.querySelector('[data-testid="usage-strip-delta"]').innerText`,
    )).includes("0 tokens"),
    "Unavailable usage must not be reported as zero tokens",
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
  await browser.waitFor(
    `document.querySelector(${
      JSON.stringify(testId("approval-select-new-chat"))
    })?.value === "auto"`,
    "New chats should default to Approve for me",
  );
  assert.deepEqual(
    await browser.evaluate(
      `[...document.querySelector(${
        JSON.stringify(testId("approval-select-new-chat"))
      }).options].map(option => option.value)`,
    ),
    ["ask", "auto", "full", "read-only"],
    "The approval selector should offer the available permission presets",
  );
  for (const mode of ["full", "read-only", "auto"]) {
    await browser.select(testId("approval-select-new-chat"), mode);
    assert.equal(
      await browser.evaluate(
        `document.querySelector(${JSON.stringify(testId("approval-select-new-chat"))}).value`,
      ),
      mode,
    );
  }
  await browser.click(".native-picker");
  await browser.waitFor(
    'document.querySelector("#new-folder")?.value === "/tmp/projects/new-project"',
    "Folder selection did not reach the new-chat launcher",
  );
  await browser.fill("#new-title", "New workspace chat");
  await browser.select(testId("model-select-new-chat"), "model-b");
  await browser.select(testId("effort-select-new-chat"), "high");
  freshDetailGate = new Promise((resolve) => {
    releaseFreshDetails = resolve;
  });
  await browser.click(".start-chat-button");
  await browser.waitFor(
    `!!document.querySelector(${JSON.stringify(testId("chat-pane-gamma"))})`,
    "New folder-based chat did not open a column",
  );
  const created = received.find((entry) => entry.path === "/api/threads")!;
  assert.equal(created.body.cwd, "/tmp/projects/new-project");
  assert.equal(created.body.model, "model-b");
  assert.equal(created.body.effort, "high");
  assert.equal(created.body.approvalMode, "auto");
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("effort-select-gamma"))})`,
    "A fresh empty chat should show settings before its history read completes",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("model-select-gamma"))}).value`,
    ),
    "model-b",
    "The new pane must immediately show the chosen model rather than its default",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("effort-select-gamma"))}).value`,
    ),
    "high",
    "The selected thinking level must be visible before the first history read returns",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("approval-select-gamma"))}).value`,
    ),
    "auto",
    "The new pane should immediately display the default automatic-review mode",
  );
  for (let attempt = 0; attempt < 100 && !freshDetailRequests; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(freshDetailRequests, "The test must hold an actual canonical chat read");
  await browser.fill(testId("composer-gamma"), "Use the selected thinking level.");
  await browser.waitFor(
    `!document.querySelector(${JSON.stringify(testId("send-gamma"))})?.disabled`,
    "A drafted fresh chat should be sendable before saving new settings",
  );
  freshProfileGate = new Promise((resolve) => {
    releaseFreshProfile = resolve;
  });
  await browser.select(testId("effort-select-gamma"), "xhigh");
  for (let attempt = 0; attempt < 100 && !freshProfileRequests; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(freshProfileRequests, "The test must hold a real profile save response");
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("send-gamma"))}).disabled`,
    ),
    true,
    "Sending must be disabled while a thinking-level change is still being saved",
  );
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
  });
  await browser.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await browser.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
  assert.equal(
    received.filter((entry) => entry.path === "/api/threads/gamma/turns").length,
    0,
    "Enter must not send with the old thinking level while a profile save is pending",
  );
  releaseFreshProfile!();
  freshProfileGate = undefined;
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("effort-select-gamma"))})?.value === "xhigh"`,
    "Thinking level should be editable before the first message is sent",
  );
  assert.equal(profiles.gamma.effort, "xhigh");
  assert.equal(profiles.gamma.approvalMode, "auto");
  assert.equal(threads.gamma.turns.length, 0, "Saving settings must not start a chat turn");
  releaseFreshDetails!();
  freshDetailGate = undefined;
  for (let attempt = 0; attempt < 100 && !freshDetailResponses; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(
    freshDetailResponses,
    "The stale history response must finish before checking settings",
  );
  await browser.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("effort-select-gamma"))}).value`,
    ),
    "xhigh",
    "An older initial history response must not overwrite a newer saved thinking level",
  );
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("effort-select-gamma"))})?.value === "xhigh"`,
    "Thinking changes on an empty chat should survive reopening the app",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("model-select-gamma"))}).value`,
    ),
    "model-b",
  );
  assert.equal(threads.gamma.turns.length, 0);
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("approval-select-gamma"))}).value`,
    ),
    "auto",
    "Reopening a fresh chat should keep its approval mode",
  );
  await browser.fill(testId("composer-gamma"), "Use the selected thinking level.");
  await browser.click(testId("send-gamma"));
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("composer-gamma"))})?.value === ""`,
    "The first message should send after changing a fresh chat's thinking level",
  );
  const firstGammaSend = received.find((entry) => entry.path === "/api/threads/gamma/turns")!;
  assert.equal(firstGammaSend.body.model, "model-b");
  assert.equal(firstGammaSend.body.effort, "xhigh");
  assert.equal(firstGammaSend.body.approvalMode, "auto");
  console.log(
    "✓ New chats preserve selected settings immediately and allow changes before sending",
  );

  await browser.click('[data-testid="new-chat-in-folder"][data-cwd="/tmp/projects/alpha"]');
  await browser.waitFor(
    'document.querySelector("#new-folder")?.value === "/tmp/projects/alpha"',
    "Starting a chat in an existing folder should prefill that exact directory",
  );
  assert.equal(
    await browser.evaluate(
      `document.querySelector(${JSON.stringify(testId("approval-select-new-chat"))}).value`,
    ),
    "auto",
    "Every new-chat launcher should start in Approve for me mode",
  );
  await browser.fill("#new-title", "Another chat in alpha");
  await browser.click(".start-chat-button");
  await browser.waitFor(
    `document.querySelector(${JSON.stringify(testId("chat-pane-gamma2"))})`,
    "New chat in an existing workspace did not open",
  );
  const createdInFolder = received.filter((entry) => entry.path === "/api/threads").at(-1)!;
  assert.equal(createdInFolder.body.cwd, "/tmp/projects/alpha");
  assert.equal(createdInFolder.body.approvalMode, "auto");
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
  assert.equal(
    received.filter((entry) => entry.path === "/api/open-html").length,
    5,
    "Reloading, receiving events, changing settings, and creating chats must not open HTML files",
  );

  await browser.fill(testId("composer-alpha"), "Preserve the alpha draft while moving chats.");
  await browser.fill(testId("composer-delta"), "Preserve the focused delta draft.");
  const widthsBeforeReorder = await browser.evaluate<Record<string, string>>(
    `Object.fromEntries([...document.querySelectorAll('.chat-pane')].map((pane) => [pane.id, pane.style.width]))`,
  );
  assert.deepEqual(await browser.evaluate(paneOrder), [
    "alpha",
    "delta",
    "gamma2",
    "beta",
    "shadow",
    "gamma",
  ]);
  await dragHeader(browser, testId("chat-drag-delta"), testId("chat-drop-alpha"), "before");
  await browser.waitFor(
    orderIs(["delta", "alpha", "gamma2", "beta", "shadow", "gamma"]),
    "Dragging a chat header should reorder chats within its working folder",
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('.chat-pane.focused')?.id`),
    "pane-delta",
    "Moving a focused chat should keep that conversation focused",
  );
  await dragHeader(browser, testId("chat-drag-delta"), testId("chat-drop-beta"), "after");
  assert.deepEqual(
    await browser.evaluate(paneOrder),
    ["delta", "alpha", "gamma2", "beta", "shadow", "gamma"],
    "Dragging a chat across folders must not change its cwd or split a folder group",
  );
  await dragHeader(
    browser,
    '[data-testid="workspace-drag"][data-cwd="/tmp/projects/alpha"]',
    '[data-testid="workspace-drop"][data-cwd="/tmp/projects/beta"]',
    "after",
  );
  const reordered = ["beta", "delta", "alpha", "gamma2", "shadow", "gamma"];
  await browser.waitFor(
    orderIs(reordered),
    "Dragging a folder header should move the whole folder group with its internal order",
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('.chat-pane.focused')?.id`),
    "pane-delta",
    "Moving a folder group should preserve the focused conversation",
  );
  await browser.evaluate(`(() => {
    const target = document.querySelector('[data-testid="chat-drop-alpha"]');
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "beta");
    target.dispatchEvent(new DragEvent("dragover", {bubbles: true, cancelable: true, dataTransfer}));
    target.dispatchEvent(new DragEvent("drop", {bubbles: true, cancelable: true, dataTransfer}));
  })()`);
  assert.deepEqual(
    await browser.evaluate(paneOrder),
    reordered,
    "Dropping external text must not reorder chats",
  );
  assert.deepEqual(
    await browser.evaluate(
      `Object.fromEntries([...document.querySelectorAll('.chat-pane')].map((pane) => [pane.id, pane.style.width]))`,
    ),
    widthsBeforeReorder,
    "Reordering must preserve each column's width",
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="composer-alpha"]').value`),
    "Preserve the alpha draft while moving chats.",
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="composer-delta"]').value`),
    "Preserve the focused delta draft.",
  );
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `${
      orderIs(reordered)
    } && [...document.querySelectorAll('.chat-pane')].every((pane) => !pane.querySelector('.pane-loading'))`,
    "Reordered chats and folder groups should survive a reload",
  );
  assert.deepEqual(
    await browser.evaluate(
      `Object.fromEntries([...document.querySelectorAll('.chat-pane')].map((pane) => [pane.id, pane.style.width]))`,
    ),
    widthsBeforeReorder,
  );
  assert.equal(
    await browser.evaluate(`document.querySelector('[data-testid="composer-alpha"]').value`),
    "Preserve the alpha draft while moving chats.",
    "Reloading the reordered layout should preserve unsent drafts",
  );
  await browser.evaluate(
    'window.dispatchEvent(new KeyboardEvent("keydown", {key:"1", metaKey:true, bubbles:true}))',
  );
  await browser.waitFor(
    'document.activeElement?.id === "composer-beta"',
    "Chat shortcuts should follow the reordered visual columns after reload",
  );
  console.log("✓ Dragged chats and folder groups keep their order, focus, widths, and drafts");

  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 4000,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await browser.waitFor(
    `document.querySelector('.panels-area').clientWidth > 3000`,
    "The equal-width check needs enough room to share space above the column minimum",
  );
  const layoutBeforeEqual = await browser.evaluate<{
    order: string[];
    focused: string;
    drafts: Record<string, string>;
    widths: number[];
  }>(`({
    order: ${paneOrder},
    focused: document.querySelector('.chat-pane.focused')?.id,
    drafts: Object.fromEntries([...document.querySelectorAll('.chat-pane textarea')].map(input => [input.id, input.value])),
    widths: [...document.querySelectorAll('.chat-pane')].map(pane => pane.getBoundingClientRect().width),
  })`);
  assert.ok(new Set(layoutBeforeEqual.widths).size > 1, "The button should resize unequal columns");
  const availableEqualWidth = `(() => {
    const area = document.querySelector('.panels-area');
    const style = getComputedStyle(area);
    const groups = area.querySelectorAll('.workspace-group').length;
    const count = area.querySelectorAll('.chat-pane').length;
    const available = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (parseFloat(style.columnGap) || 0) * Math.max(0, groups - 1);
    return Math.max(340, Math.min(900, available / count));
  })()`;
  const expectedEqualWidth = await browser.evaluate<number>(availableEqualWidth);
  await browser.click(testId("equal-column-widths"));
  await browser.waitFor(
    `(() => { const widths = [...document.querySelectorAll('.chat-pane')].map(pane => pane.getBoundingClientRect().width); return widths.length === ${reordered.length} && widths.every(width => Math.abs(width - ${expectedEqualWidth}) <= 1); })()`,
    "Equal widths should share the available workspace between all open columns",
  );
  const visibleSidebarArea = await browser.evaluate<number>(
    `document.querySelector('.panels-area').clientWidth`,
  );
  await browser.click('[aria-label="Hide sidebar"]');
  await browser.waitFor(
    `!document.querySelector('.sidebar') && (() => {
      const button = document.querySelector('[data-testid="equal-column-widths"]');
      const bounds = button?.getBoundingClientRect();
      return bounds && bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
    })()`,
    "Equal widths should remain visible and accessible when the sidebar is hidden",
  );
  const hiddenSidebarArea = await browser.evaluate<number>(
    `document.querySelector('.panels-area').clientWidth`,
  );
  assert.ok(
    hiddenSidebarArea > visibleSidebarArea,
    "Hiding the sidebar should free space for the open chats",
  );
  const expectedHiddenWidth = await browser.evaluate<number>(availableEqualWidth);
  assert.ok(
    expectedHiddenWidth > expectedEqualWidth,
    "The unclamped equal column width should grow with the sidebar hidden",
  );
  await browser.click(testId("equal-column-widths"));
  await browser.waitFor(
    `[...document.querySelectorAll('.chat-pane')].every(pane => Math.abs(pane.getBoundingClientRect().width - ${expectedHiddenWidth}) <= 1)`,
    "The collapsed-sidebar action should equalize columns using the wider workspace",
  );
  await browser.click('[aria-label="Show sidebar"]');
  await browser.waitFor(
    `document.querySelector('.sidebar') && document.querySelector('.panels-area').clientWidth === ${visibleSidebarArea}`,
    "Showing the sidebar should restore the narrower workspace",
  );
  await browser.click(testId("equal-column-widths"));
  await browser.waitFor(
    `[...document.querySelectorAll('.chat-pane')].every(pane => Math.abs(pane.getBoundingClientRect().width - ${expectedEqualWidth}) <= 1)`,
    "Equal widths should account for the visible sidebar after reopening it",
  );
  const equalWidths = await browser.evaluate<number[]>(
    `[...document.querySelectorAll('.chat-pane')].map(pane => pane.getBoundingClientRect().width)`,
  );
  assert.equal(new Set(equalWidths).size, 1, "All open columns should have exactly the same width");
  assert.deepEqual(await browser.evaluate(paneOrder), layoutBeforeEqual.order);
  assert.equal(
    await browser.evaluate(`document.querySelector('.chat-pane.focused')?.id`),
    layoutBeforeEqual.focused,
    "Equalizing columns must preserve the focused chat",
  );
  assert.deepEqual(
    await browser.evaluate(
      `Object.fromEntries([...document.querySelectorAll('.chat-pane textarea')].map(input => [input.id, input.value]))`,
    ),
    layoutBeforeEqual.drafts,
    "Equalizing columns must preserve every unsent draft",
  );
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `${
      orderIs(reordered)
    } && [...document.querySelectorAll('.chat-pane')].every(pane => !pane.querySelector('.pane-loading'))`,
    "The equalized layout should reload all existing chats in their saved order",
  );
  assert.deepEqual(
    await browser.evaluate(
      `[...document.querySelectorAll('.chat-pane')].map(pane => pane.getBoundingClientRect().width)`,
    ),
    equalWidths,
    "Equal column widths must survive a reload",
  );
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await browser.waitFor(
    `document.querySelector('.panels-area').clientWidth < 1600`,
    "The browser should return to its normal workspace width",
  );
  await browser.click(testId("equal-column-widths"));
  await browser.waitFor(
    `[...document.querySelectorAll('.chat-pane')].every(pane => pane.getBoundingClientRect().width === 340)`,
    "Equalizing many chats should preserve the readable minimum column width",
  );
  console.log(
    "✓ Equal widths stays accessible with either sidebar layout, shares available space, and preserves chats and drafts",
  );

  bootstrap.capabilities = undefined;
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector('[data-testid="model-select-beta"]')`,
    "Legacy-server compatibility should still load existing chat controls",
  );
  assert.equal(
    await browser.evaluate(`document.querySelectorAll('[data-testid^="approval-select-"]').length`),
    0,
    "Approval controls must wait for backend capability confirmation",
  );
  bootstrap.capabilities = { approvalModes: true, billingHistory: true };
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector('[data-testid="approval-select-beta"]')`,
    "Approval controls should become available when the backend supports them",
  );
  console.log("✓ Approval controls wait for backend support during updates");

  // Let the new-pane focus scroll settle before capturing the initial workspace edge.
  await browser.evaluate(`new Promise((resolve) => setTimeout(() => {
    document.querySelector('.panels-area').scrollTo({left: 0, behavior: 'instant'});
    requestAnimationFrame(resolve);
  }, 120))`);
  await browser.screenshot("/tmp/codices-browser-smoke.png");

  const firstPrompt = "Keep this first message available for retry.";
  const firstChat = `gamma${createdCount + 1}`;
  const firstChatComposer = JSON.stringify(testId(`composer-${firstChat}`));
  const firstChatSends = () =>
    received.filter((entry) => entry.path === `/api/threads/${firstChat}/turns`);
  hideHistory = true;
  await browser.evaluate('localStorage.removeItem("codices:panels")');
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(visible("No chats yet."), "The first history load should be empty");
  await browser.click(testId("new-chat-button"));
  await browser.fill("#new-folder", "/tmp/projects/new-project");
  await browser.fill("#new-prompt", firstPrompt);
  hideHistory = false;
  rejectNextTurn = true;
  await browser.click(".start-chat-button");
  await browser.waitFor(
    `${visible("busy in another Codex client")} && document.querySelector('${
      testId("thread-entry-alpha")
    }')`,
    "The first message error should appear after saved chat history becomes available",
  );
  assert.deepEqual(
    await browser.evaluate(paneOrder),
    [firstChat],
    "History arriving after the first launch must preserve the newly opened chat",
  );
  assert.equal(firstChatSends().length, 1, "The launcher must automatically try the first message");
  assert.equal(
    await browser.evaluate(`document.querySelector(${firstChatComposer}).value`),
    firstPrompt,
  );
  await browser.navigate(`http://127.0.0.1:${server.addr.port}`);
  await browser.waitFor(
    `document.querySelector(${firstChatComposer})?.value === ${
      JSON.stringify(firstPrompt)
    } && !document.querySelector('${testId(`send-${firstChat}`)}')?.disabled`,
    "A failed first message should remain in the composer after reloading",
  );
  assert.equal(firstChatSends().length, 1, "Reloading a failed first send must wait for a retry");
  await browser.click(testId(`send-${firstChat}`));
  await browser.waitFor(
    `document.querySelector(${firstChatComposer})?.value === "" && ${visible(firstPrompt)}`,
    "Retry should send the retained message and clear the draft",
  );
  assert.deepEqual(firstChatSends().map((entry) => entry.body.text), [firstPrompt, firstPrompt]);
  console.log(
    "✓ First-launch history keeps the new chat open and a failed first message remains retryable",
  );

  const successfulPrompt = "Send this first message from the launcher.";
  const successfulChat = `gamma${createdCount + 1}`;
  await browser.click(testId("new-chat-button"));
  await browser.fill("#new-folder", "/tmp/projects/new-project");
  await browser.fill("#new-prompt", successfulPrompt);
  await browser.click(".start-chat-button");
  await browser.waitFor(
    `document.querySelector('${testId(`composer-${successfulChat}`)}')?.value === "" && ${
      visible(successfulPrompt)
    }`,
    "A successful first message should appear in the transcript with an empty composer",
  );
  assert.deepEqual(
    received.filter((entry) => entry.path === `/api/threads/${successfulChat}/turns`).map(
      (entry) => entry.body.text,
    ),
    [successfulPrompt],
  );
  console.log("✓ A successful first message automatically sends once and clears the draft");

  assert.deepEqual(browser.errors, [], "Browser should have no uncaught runtime errors");
  console.log("Browser smoke checks passed. Screenshot: /tmp/codices-browser-smoke.png");
} finally {
  releaseBillingHistory?.();
  releaseStreamedImage?.();
  releaseFreshDetails?.();
  releaseFreshProfile?.();
  await browser?.close();
  for (const controller of clients) {
    try {
      controller.close();
    } catch { /* Disconnected client. */ }
  }
  abort.abort();
  await server.finished;
}
