import assert from "node:assert/strict";
import { join } from "node:path";
import { Bridge } from "../src/server/bridge.ts";
import { createHandler } from "../src/server/http.ts";
import { RpcError } from "../src/server/rpc.ts";

async function harness() {
  const root = await Deno.makeTempDir({ prefix: "codices-http-test-" });
  await Deno.mkdir(join(root, "dist"));
  await Deno.writeTextFile(
    join(root, "dist", "index.html"),
    "<!doctype html><title>Codices test</title>",
  );
  const bridge = new Bridge({
    root,
    home: root,
    dataDir: join(root, "data"),
    host: "127.0.0.1",
    port: 4310,
    codexBin: "unused-test-binary",
  });
  bridge.status = { status: "ready" };
  const handle = createHandler(bridge);
  return { root, bridge, handle, close: () => Deno.remove(root, { recursive: true }) };
}

Deno.test("HTTP handler serves the production bundle with security headers and rejects traversal", async () => {
  const { root, handle, close } = await harness();
  try {
    const response = await handle(new Request("http://127.0.0.1:4310/"));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Codices test/);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    await Deno.writeTextFile(join(root, "secret.txt"), "outside-bundle");
    const traversed = await handle(new Request("http://127.0.0.1:4310/..%2fsecret.txt"));
    assert.equal(traversed.status, 404);
    await traversed.body?.cancel();
    await Deno.symlink(join(root, "secret.txt"), join(root, "dist", "leak.txt"));
    const symlink = await handle(new Request("http://127.0.0.1:4310/leak.txt"));
    assert.equal(
      symlink.status,
      404,
      "Assets must not follow symlinks outside the production bundle",
    );
    await symlink.body?.cancel();
    const head = await handle(new Request("http://127.0.0.1:4310/", { method: "HEAD" }));
    assert.equal(await head.text(), "");
  } finally {
    await close();
  }
});

Deno.test("HTTP surfaces protocol errors as useful ownership and missing-chat responses", async () => {
  const { bridge, handle, close } = await harness();
  try {
    bridge.read = () => Promise.reject(new RpcError("Thread is busy in another writer"));
    const busy = await handle(new Request("http://127.0.0.1:4310/api/threads/alpha"));
    assert.equal(busy.status, 409);
    assert.match((await busy.json()).error, /busy/);
    bridge.read = () => Promise.reject(new RpcError("Thread not found"));
    const missing = await handle(new Request("http://127.0.0.1:4310/api/threads/missing"));
    assert.equal(missing.status, 404);
    await missing.body?.cancel();
    const invalid = await handle(
      new Request("http://127.0.0.1:4310/api/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad",
      }),
    );
    assert.equal(invalid.status, 400);
    await invalid.body?.cancel();
  } finally {
    await close();
  }
});

Deno.test("SSE listeners are removed when a browser closes its stream", async () => {
  const { bridge, handle, close } = await harness();
  try {
    const response = await handle(new Request("http://127.0.0.1:4310/api/events"));
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    assert.equal(bridge.listeners.size, 1);
    const reader = response.body!.getReader();
    const initial = await reader.read();
    assert.match(new TextDecoder().decode(initial.value), /"type":"connection"/);
    await reader.cancel();
    assert.equal(bridge.listeners.size, 0, "Closed panes must not leak event subscribers");
  } finally {
    await close();
  }
});
