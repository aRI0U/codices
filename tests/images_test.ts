import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getItemImages, type TranscriptImage } from "../src/shared/images.ts";
import type { Thread, TranscriptItem } from "../src/shared/types.ts";
import { Bridge, HttpError } from "../src/server/bridge.ts";
import { createHandler } from "../src/server/http.ts";
import { imageResponse, MAX_IMAGE_BYTES, readImage } from "../src/server/images.ts";
import { CodexRpc } from "../src/server/rpc.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGNgaPj/n+FEyn8AEp0EqkKrMxMAAAAASUVORK5CYII=";
const pngBytes = Uint8Array.from(atob(PNG), (character) => character.charCodeAt(0));
const status = (expected: number) => (error: unknown) =>
  error instanceof HttpError && error.status === expected;

class ImageRpc extends CodexRpc {
  calls: { method: string; params: Record<string, unknown> }[] = [];
  handler: (params: Record<string, unknown>) => unknown | Promise<unknown> = () => ({});
  override call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    assert.equal(method, "thread/read", "Reading an image must never resume or run a thread");
    return Promise.resolve().then(() => this.handler(params)) as Promise<T>;
  }
}

async function fixture() {
  const root = await Deno.makeTempDir({ prefix: "codices-images-test-" });
  const cwd = join(root, "project");
  const home = join(root, "home");
  await Deno.mkdir(cwd);
  await Deno.mkdir(home);
  const threads = new Map<string, Thread>();
  const rpc = new ImageRpc();
  rpc.handler = (params) => ({ thread: structuredClone(threads.get(String(params.threadId))) });
  const bridge = new Bridge({
    root,
    home,
    dataDir: join(root, "data"),
    host: "127.0.0.1",
    port: 4310,
    codexBin: "unused",
  }, rpc);
  bridge.status = { status: "ready" };
  const addThread = (id: string, items: TranscriptItem[]) => {
    const thread: Thread = {
      id,
      cwd,
      preview: "Image test",
      createdAt: 1,
      updatedAt: 1,
      status: { type: "notLoaded" },
      turns: [{ id: "turn-one", status: "completed", items }],
    };
    threads.set(id, thread);
    return thread;
  };
  return {
    root,
    cwd,
    home,
    rpc,
    bridge,
    addThread,
    close: () => Deno.remove(root, { recursive: true }),
  };
}

Deno.test("image extraction recognizes explicit plots, attachments, Markdown images and references", () => {
  assert.deepEqual(getItemImages({ id: "view", type: "imageView", path: "/tmp/chart.png" }), [{
    source: "/tmp/chart.png",
    alt: "Viewed image",
    kind: "attachment",
  }]);
  const markdown = getItemImages({
    id: "reply",
    type: "agentMessage",
    text:
      "![Plot](<plots/a chart.png>)\n\n![Comparison][plot]\n\n[plot]: plots/second.svg\n\n`![Code](secret.png)`\n\n```md\n![Fence](hidden.png)\n```\n\n[Link](ordinary.png)",
  });
  assert.deepEqual(markdown, [
    { source: "plots/a chart.png", alt: "Plot", kind: "markdown" },
    { source: "plots/second.svg", alt: "Comparison", kind: "markdown" },
  ]);
  assert.deepEqual(
    getItemImages({
      id: "user",
      type: "userMessage",
      content: [
        { type: "text", text: "![Inline](plot.png)" },
        { type: "localImage", path: "input.png" },
        { type: "image", url: "data:image/png;base64," + PNG },
      ],
    }).map((image) => [image.source, image.kind]),
    [
      ["plot.png", "markdown"],
      ["input.png", "attachment"],
      ["data:image/png;base64," + PNG, "attachment"],
    ],
  );
  assert.equal(
    getItemImages({ id: "plan", type: "plan", text: "![Plan](plan.png)" })[0].source,
    "plan.png",
  );
  assert.equal(
    getItemImages({ id: "think", type: "reasoning", summary: ["![Plot](summary.png)"] })[0].source,
    "summary.png",
  );
});

Deno.test("image extraction reads tool image content without granting access from arbitrary tool arguments", () => {
  const result = getItemImages({
    id: "tool",
    type: "mcpToolCall",
    arguments: { path: "not-an-image-reference.png" },
    result: {
      content: [
        { type: "text", text: "A plot was generated." },
        { type: "image", mimeType: "image/png", data: PNG },
        { type: "image", mimeType: "text/html", data: "not-an-image" },
      ],
    },
  });
  assert.deepEqual(result, [{
    source: "data:image/png;base64," + PNG,
    alt: "Image",
    kind: "toolResult",
  }]);
  assert.equal(
    getItemImages({
      id: "dynamic",
      type: "dynamicToolCall",
      contentItems: [
        { type: "image", imageUrl: "data:image/png;base64," + PNG },
      ],
    })[0].source,
    "data:image/png;base64," + PNG,
  );
  assert.deepEqual(
    getItemImages({
      id: "code",
      type: "commandExecution",
      command: "cat secret.png",
      output: "secret.png",
    }),
    [],
  );
});

Deno.test("image files resolve against chat cwd, home, file URLs and literal filenames", async () => {
  const f = await fixture();
  try {
    const path = join(f.cwd, "a chart.png");
    await Deno.writeFile(path, pngBytes);
    await Deno.writeFile(join(f.home, "home.png"), pngBytes);
    await Deno.writeFile(join(f.cwd, "literal%20#name.png"), pngBytes);
    const sources: [string, TranscriptImage["kind"]?][] = [
      ["a chart.png"],
      [path],
      [pathToFileURL(path).href],
      ["a%20chart.png?v=2#plot", "markdown"],
      ["~/home.png"],
      ["literal%20#name.png"],
    ];
    for (const [source, kind] of sources) {
      const image = await readImage(source, f.cwd, f.home, kind);
      assert.equal(image.mime, "image/png");
      assert.deepEqual(image.bytes, pngBytes);
    }
    const data = await readImage("data:image/png;base64," + PNG, f.cwd, f.home);
    assert.deepEqual(data.bytes, pngBytes);
  } finally {
    await f.close();
  }
});

Deno.test("Markdown image files stay inside the canonical workspace", async () => {
  const f = await fixture();
  try {
    const workspaceAlias = join(f.root, "workspace-alias");
    const plot = join(f.cwd, "plot.png");
    const adjacentFolder = join(f.root, "project-archive");
    const archivedPlot = join(adjacentFolder, "plot.png");
    await Deno.mkdir(adjacentFolder);
    await Deno.writeFile(plot, pngBytes);
    await Deno.writeFile(archivedPlot, pngBytes);
    await Deno.writeFile(join(f.home, "plot.png"), pngBytes);
    await Deno.symlink(f.cwd, workspaceAlias);
    await Deno.symlink(plot, join(f.cwd, "plot-link.png"));
    await Deno.symlink(adjacentFolder, join(f.cwd, "archive"));

    for (const reference of ["plot.png", plot, pathToFileURL(plot).href, "plot-link.png"]) {
      const image = await readImage(reference, workspaceAlias, f.home, "markdown");
      assert.deepEqual(image.bytes, pngBytes);
    }
    for (
      const reference of [
        "../project-archive/plot.png",
        archivedPlot,
        pathToFileURL(archivedPlot).href,
        "archive/plot.png",
        "~/plot.png",
      ]
    ) {
      await assert.rejects(
        () => readImage(reference, workspaceAlias, f.home, "markdown"),
        status(403),
      );
    }

    const attachment = await readImage(archivedPlot, workspaceAlias, f.home);
    assert.deepEqual(attachment.bytes, pngBytes);
    const embedded = await readImage(
      "data:image/png;base64," + PNG,
      workspaceAlias,
      f.home,
      "markdown",
    );
    assert.deepEqual(embedded.bytes, pngBytes);
  } finally {
    await f.close();
  }
});

Deno.test("image reads reject missing, remote, non-image and oversized sources", async () => {
  const f = await fixture();
  try {
    await Deno.writeTextFile(join(f.cwd, "secret.png"), "private non-image contents");
    const large = await Deno.open(join(f.cwd, "large.png"), { create: true, write: true });
    await large.truncate(MAX_IMAGE_BYTES + 1);
    large.close();
    for (
      const [source, code] of [
        ["missing.png", 404],
        [".", 404],
        ["secret.png", 415],
        ["large.png", 413],
        ["https://example.com/plot.png", 400],
        ["file://remote-server/plot.png", 400],
        ["javascript:alert(1)", 400],
        ["bad\0.png", 400],
        ["data:text/html;base64,PHNjcmlwdD4=", 415],
        ["data:image/png;base64,%%%", 415],
        ["data:image/jpeg;base64," + PNG, 415],
      ] as const
    ) {
      await assert.rejects(() => readImage(source, f.cwd, f.home), status(code), source);
    }
  } finally {
    await f.close();
  }
});

Deno.test("SVG image responses remain sandboxed when opened as a full document", async () => {
  const f = await fixture();
  try {
    const svg =
      '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>';
    await Deno.writeTextFile(join(f.cwd, "chart.svg"), svg);
    const image = await readImage("chart.svg", f.cwd, f.home);
    const response = imageResponse(image);
    assert.equal(response.headers.get("content-type"), "image/svg+xml");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const csp = response.headers.get("content-security-policy")!;
    assert.match(csp, /(?:^|;)\s*sandbox(?:;|$)/);
    assert.match(csp, /default-src 'none'/);
    assert.doesNotMatch(csp, /allow-scripts|allow-same-origin|https:/);
    assert.equal(await response.text(), svg);
    await Deno.writeTextFile(
      join(f.cwd, "entity.svg"),
      '<!DOCTYPE svg [<!ENTITY x "expand">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>',
    );
    await assert.rejects(() => readImage("entity.svg", f.cwd, f.home), status(415));
  } finally {
    await f.close();
  }
});

Deno.test("saved image lookups coalesce reads and cannot cross chat or item boundaries", async () => {
  const f = await fixture();
  try {
    f.addThread("alpha", [{
      id: "images",
      type: "userMessage",
      content: [
        { type: "localImage", path: "one.png" },
        { type: "localImage", path: "two.png" },
      ],
    }]);
    f.addThread("beta", []);
    const [one, two] = await Promise.all([
      f.bridge.imageSource("alpha", "images", 0),
      f.bridge.imageSource("alpha", "images", 1),
    ]);
    assert.equal(one.source, "one.png");
    assert.equal(two.source, "two.png");
    assert.equal(one.cwd, f.cwd);
    assert.equal(f.rpc.calls.length, 1, "Concurrent images share a history read");
    assert.equal(f.bridge.managed.size, 0, "Viewing saved images never takes writer ownership");
    await assert.rejects(() => f.bridge.imageSource("beta", "images", 0), status(404));
    await assert.rejects(() => f.bridge.imageSource("alpha", "forged", 0), status(404));
    await assert.rejects(() => f.bridge.imageSource("alpha", "images", 5), status(404));
    await assert.rejects(() => f.bridge.imageSource("alpha", "images", -1), status(400));
    await assert.rejects(() => f.bridge.imageSource("alpha", "images", 0.5), status(400));
  } finally {
    await f.close();
  }
});

Deno.test("live image and Markdown events are available before their items are persisted", async () => {
  const f = await fixture();
  try {
    f.addThread("alpha", []);
    await f.bridge.read("alpha");
    const before = f.rpc.calls.length;
    f.rpc.onMessage?.({
      method: "item/completed",
      params: {
        threadId: "alpha",
        turnId: "active",
        item: { id: "new-plot", type: "imageView", path: "live.png" },
      },
    });
    assert.equal((await f.bridge.imageSource("alpha", "new-plot", 0)).source, "live.png");
    f.rpc.onMessage?.({
      method: "item/started",
      params: {
        threadId: "alpha",
        turnId: "active",
        item: { id: "reply", type: "agentMessage", text: "" },
      },
    });
    for (const delta of ["Here is the chart: ![", "Live plot](plots/live.svg)"]) {
      f.rpc.onMessage?.({
        method: "item/agentMessage/delta",
        params: {
          threadId: "alpha",
          turnId: "active",
          itemId: "reply",
          delta,
        },
      });
    }
    assert.equal((await f.bridge.imageSource("alpha", "reply", 0)).source, "plots/live.svg");
    assert.equal(
      f.rpc.calls.length,
      before,
      "New live images must not depend on a stale saved-history read",
    );
  } finally {
    await f.close();
  }
});

Deno.test("a stale cold history response cannot overwrite a newer live image", async () => {
  const f = await fixture();
  try {
    f.addThread("alpha", []);
    let release!: (value: unknown) => void;
    f.rpc.handler = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const lookup = f.bridge.imageSource("alpha", "plot", 0);
    await Promise.resolve();
    f.rpc.onMessage?.({
      method: "item/completed",
      params: {
        threadId: "alpha",
        turnId: "active",
        item: { id: "plot", type: "imageView", path: "new.png" },
      },
    });
    release({ thread: f.addThread("alpha", []) });
    assert.equal((await lookup).source, "new.png");
  } finally {
    await f.close();
  }
});

Deno.test("image HTTP endpoint serves only transcript-selected bytes and preserves request boundaries", async () => {
  const f = await fixture();
  try {
    await Deno.writeFile(join(f.cwd, "plot.png"), pngBytes);
    f.addThread("alpha", [{ id: "plot", type: "imageView", path: "plot.png" }]);
    f.addThread("beta", []);
    const handle = createHandler(f.bridge);
    const url = "http://127.0.0.1:4310/api/threads/alpha/images?itemId=plot&index=0";
    const image = await handle(new Request(url + "&path=/arbitrary/file"));
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.equal(image.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), pngBytes);
    const head = await handle(new Request(url, { method: "HEAD" }));
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(pngBytes.length));
    assert.equal(await head.text(), "");
    for (
      const [input, code] of [
        [url.replace("alpha", "beta"), 404],
        [url.replace("itemId=plot", "itemId=forged"), 404],
        [url.replace("index=0", "index=-1"), 400],
        [url.replace("index=0", "index=1e2"), 400],
      ] as const
    ) {
      const rejected = await handle(new Request(input));
      assert.equal(rejected.status, code);
      await rejected.body?.cancel();
    }
    const crossSite = await handle(
      new Request(url, { headers: { "sec-fetch-site": "cross-site" } }),
    );
    assert.equal(crossSite.status, 403);
    await crossSite.body?.cancel();
    assert.equal(f.bridge.managed.size, 0);
  } finally {
    await f.close();
  }
});

Deno.test("tool result previews use workspace files and still accept embedded images", async () => {
  const f = await fixture();
  try {
    const literalFilename = "plot%20#version.png";
    const externalFile = join(f.home, "plot.png");
    await Deno.writeFile(join(f.cwd, literalFilename), pngBytes);
    await Deno.writeFile(externalFile, pngBytes);
    const toolImages = [
      { type: "localImage", path: literalFilename },
      { type: "image", url: pathToFileURL(externalFile).href },
      { type: "image", data: PNG, mimeType: "image/png" },
    ];
    f.addThread("alpha", [
      { id: "mcp", type: "mcpToolCall", result: { content: toolImages } },
      { id: "dynamic", type: "dynamicToolCall", contentItems: toolImages },
      { id: "function", type: "functionCallOutput", output: toolImages },
      { id: "runtime", type: "imageView", path: externalFile },
      {
        id: "attached",
        type: "userMessage",
        content: [{ type: "localImage", path: externalFile }],
      },
    ]);
    const handle = createHandler(f.bridge);
    const preview = (itemId: string, index = 0) =>
      handle(
        new Request(
          `http://127.0.0.1:4310/api/threads/alpha/images?itemId=${itemId}&index=${index}`,
        ),
      );
    for (const itemId of ["mcp", "dynamic", "function"]) {
      for (const index of [0, 2]) {
        const displayed = await preview(itemId, index);
        assert.equal(displayed.status, 200);
        assert.deepEqual(new Uint8Array(await displayed.arrayBuffer()), pngBytes);
      }
      const outside = await preview(itemId, 1);
      assert.equal(outside.status, 403);
      await outside.body?.cancel();
    }
    for (const itemId of ["runtime", "attached"]) {
      const displayed = await preview(itemId);
      assert.equal(displayed.status, 200);
      assert.deepEqual(new Uint8Array(await displayed.arrayBuffer()), pngBytes);
    }
  } finally {
    await f.close();
  }
});
