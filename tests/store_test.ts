import { ProfileStore } from "../src/server/store.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("per-chat profiles persist independently across concurrent updates and restart", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-profile-test-" });
  try {
    const store = new ProfileStore(directory);
    await store.load();
    await Promise.all([
      store.set("alpha", { model: "model-a", effort: "high" }),
      store.set("beta", { model: "model-b", effort: "low" }),
    ]);
    const restarted = new ProfileStore(directory);
    await restarted.load();
    assert(restarted.get("alpha")?.effort === "high", "Alpha effort must persist");
    assert(restarted.get("beta")?.model === "model-b", "Beta model must persist independently");
    const copy = restarted.get("alpha")!;
    copy.model = "accidental-mutation";
    assert(restarted.get("alpha")?.model === "model-a", "Get must return a defensive copy");
    await restarted.set("alpha", { model: "updated-a", effort: "xhigh" });
    assert(restarted.get("beta")?.effort === "low", "Editing alpha must not alter beta");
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
