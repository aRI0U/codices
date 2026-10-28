import assert from "node:assert/strict";
import { join } from "node:path";
import { isHeaderOnlyRollout, MAX_EMPTY_ROLLOUT_BYTES } from "../src/server/history.ts";

Deno.test("only a single matching session header proves a rollout has no history", async () => {
  const root = await Deno.makeTempDir({ prefix: "codices-empty-history-test-" });
  try {
    const path = join(root, "empty.jsonl");
    const header = JSON.stringify({ type: "session_meta", payload: { id: "fresh", cwd: root } });
    await Deno.writeTextFile(path, `${header}\n`);
    assert.equal(await isHeaderOnlyRollout(path, "fresh"), true);
    assert.equal(await isHeaderOnlyRollout(path, "another"), false);
    for (
      const contents of [
        "",
        "not-json",
        "null\n",
        JSON.stringify({ type: "session_meta", payload: { id: "another" } }),
        `${header}\n${header}\n`,
        `${header}\n{"type":"event_msg","payload":{"type":"user_message","message":"Existing history"}}\n`,
        `${header}\n{"type":"event_msg","payload":{"type":"task_started"}}\n`,
        `${header}\n{broken\n`,
      ]
    ) {
      await Deno.writeTextFile(path, contents);
      assert.equal(await isHeaderOnlyRollout(path, "fresh"), false, contents);
    }
    await Deno.writeFile(path, new Uint8Array([255, 254, 0]));
    assert.equal(
      await isHeaderOnlyRollout(path, "fresh"),
      false,
      "Invalid UTF-8 is not empty history",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("empty-rollout checks are bounded and fail closed for missing or invalid files", async () => {
  const root = await Deno.makeTempDir({ prefix: "codices-empty-history-bounds-" });
  try {
    const path = join(root, "large.jsonl");
    const file = await Deno.open(path, { write: true, create: true });
    await file.truncate(MAX_EMPTY_ROLLOUT_BYTES + 1);
    file.close();
    for (
      const reference of [path, join(root, "missing.jsonl"), root, "relative.jsonl", null, "bad\0"]
    ) {
      assert.equal(await isHeaderOnlyRollout(reference, "fresh"), false);
    }
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
