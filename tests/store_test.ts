import assert from "node:assert/strict";
import { join } from "node:path";
import { ProfileStore } from "../src/server/store.ts";

Deno.test("per-chat profiles persist independently across concurrent updates and restart", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-profile-test-" });
  try {
    const store = new ProfileStore(directory);
    await store.load();
    await Promise.all([
      store.set("alpha", { model: "model-a", effort: "high", approvalMode: "auto" }),
      store.set("beta", { model: "model-b", effort: "low", approvalMode: "ask" }),
    ]);
    const restarted = new ProfileStore(directory);
    await restarted.load();
    assert(restarted.get("alpha")?.effort === "high", "Alpha effort must persist");
    assert(restarted.get("beta")?.model === "model-b", "Beta model must persist independently");
    assert(restarted.get("alpha")?.approvalMode === "auto", "Automatic review must persist");
    assert(restarted.get("beta")?.approvalMode === "ask", "Each chat must retain its own reviewer");
    const copy = restarted.get("alpha")!;
    copy.model = "accidental-mutation";
    copy.approvalMode = "full";
    assert(restarted.get("alpha")?.model === "model-a", "Get must return a defensive copy");
    assert(restarted.get("alpha")?.approvalMode === "auto", "Mode copies must be defensive too");
    await restarted.set("alpha", { model: "updated-a", effort: "xhigh", approvalMode: "full" });
    assert(restarted.get("beta")?.effort === "low", "Editing alpha must not alter beta");
    assert(
      restarted.get("beta")?.approvalMode === "ask",
      "Editing alpha must not alter beta's mode",
    );
    const files = [];
    for await (const entry of Deno.readDir(directory)) files.push(entry.name);
    assert(
      files.length === 1 && files[0] === "profiles.json",
      "Atomic writes must not leave temp files",
    );
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("profile loading accepts legacy preferences and rejects malformed approval state", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-profile-test-" });
  try {
    const path = join(directory, "profiles.json");
    const legacy = { model: null, effort: "medium" };
    const store = new ProfileStore(directory);
    await Deno.writeTextFile(path, JSON.stringify({ version: 1, profiles: { legacy } }));
    await store.load();
    assert.deepEqual(store.get("legacy"), legacy);
    assert.equal(store.get("constructor"), undefined);

    for (
      const profiles of [[], { legacy: null }, { legacy: { ...legacy, approvalMode: "invalid" } }]
    ) {
      const contents = JSON.stringify({ version: 1, profiles });
      await Deno.writeTextFile(path, contents);
      await assert.rejects(() => store.load(), /Could not load Codices profiles/);
      assert.equal(await Deno.readTextFile(path), contents);
    }
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("profile loading rejects oversized files and symbolic links", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-profile-test-" });
  try {
    const path = join(directory, "profiles.json");
    const store = new ProfileStore(directory);
    await Deno.writeTextFile(path, "");
    await Deno.truncate(path, 32 * 1024 * 1024);
    await assert.rejects(() => store.load(), /Could not load Codices profiles/);

    await Deno.remove(path);
    const otherwiseValid = join(directory, "valid-profiles.json");
    await Deno.writeTextFile(otherwiseValid, '{"version":1,"profiles":{}}');
    await Deno.symlink(otherwiseValid, path);
    await assert.rejects(() => store.load(), /Could not load Codices profiles/);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
