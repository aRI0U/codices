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
