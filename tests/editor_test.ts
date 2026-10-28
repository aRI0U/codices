import assert from "node:assert/strict";
import { join } from "node:path";
import { HttpError } from "../src/server/bridge.ts";
import { buildEditorCommand, type EditorCommand, openInVSCode } from "../src/server/editor.ts";

Deno.test("editor commands pass workspace paths as arguments on supported platforms", () => {
  const folder = '/tmp/a folder; $(echo unsafe) "quoted"';
  assert.deepEqual(buildEditorCommand(folder, "darwin"), {
    command: "open",
    args: ["-b", "com.microsoft.VSCode", folder],
  });
  assert.deepEqual(buildEditorCommand(folder, "linux"), {
    command: "code",
    args: ["--reuse-window", folder],
  });
  assert.throws(
    () => buildEditorCommand(folder, "windows"),
    (error: unknown) => error instanceof HttpError && error.status === 501,
  );
});

Deno.test("explicit editor action canonicalizes a real directory and invokes its launcher once", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-editor-" });
  const workspace = join(directory, 'workspace with spaces; $() "quotes"');
  const calls: EditorCommand[] = [];
  try {
    await Deno.mkdir(workspace);
    const result = await openInVSCode(workspace, {
      platform: "darwin",
      launch: (command) => {
        calls.push(command);
        return Promise.resolve(true);
      },
    });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(calls, [{
      command: "open",
      args: ["-b", "com.microsoft.VSCode", await Deno.realPath(workspace)],
    }]);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("invalid editor targets never invoke the launcher", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-editor-" });
  const file = join(directory, "file.txt");
  let launched = false;
  const launch = () => {
    launched = true;
    return Promise.resolve(true);
  };
  try {
    await Deno.writeTextFile(file, "not a directory");
    for (
      const input of [
        undefined,
        null,
        {},
        "relative/folder",
        "",
        "/tmp/\0bad",
        file,
        join(directory, "missing"),
      ]
    ) {
      await assert.rejects(
        openInVSCode(input, { launch }),
        (error: unknown) => error instanceof HttpError && error.status === 400,
      );
    }
    assert.equal(launched, false);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("editor launch failures expose actionable errors without subprocess output", async () => {
  const directory = await Deno.makeTempDir({ prefix: "codices-editor-" });
  try {
    for (
      const launch of [
        () => Promise.resolve(false),
        () => Promise.reject(new Error("untrusted subprocess output")),
      ]
    ) {
      await assert.rejects(
        openInVSCode(directory, { platform: "linux", launch }),
        (error: unknown) => {
          assert.ok(error instanceof HttpError);
          assert.equal(error.status, 503);
          assert.equal(error.code, "editor_unavailable");
          assert.match(error.message, /Install Visual Studio Code/);
          assert.doesNotMatch(error.message, /untrusted subprocess output/);
          return true;
        },
      );
    }
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
