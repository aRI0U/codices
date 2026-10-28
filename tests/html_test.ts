import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { htmlOpenCommand, openHtmlDocument, resolveHtmlReference } from "../src/server/html.ts";
import { HttpError } from "../src/server/bridge.ts";

Deno.test("HTML references resolve relative, absolute, file URL, encoded-space and home paths", async () => {
  const folder = await Deno.makeTempDir();
  try {
    const file = join(folder, "report with spaces.html");
    await Deno.writeTextFile(file, "<!doctype html><title>Report</title>");
    const canonical = pathToFileURL(await Deno.realPath(file));
    for (
      const ref of [
        "./report with spaces.html",
        file,
        pathToFileURL(file).href,
        "~/report%20with%20spaces.html",
      ]
    ) {
      assert.equal((await resolveHtmlReference(ref, folder, folder)).href, canonical.href);
    }
    const anchor = await resolveHtmlReference(
      "report%20with%20spaces.html:12:4?mode=preview#chart",
      folder,
      folder,
    );
    assert.equal(anchor.pathname, canonical.pathname);
    assert.equal(anchor.search, "?mode=preview");
    assert.equal(anchor.hash, "#chart");
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});
Deno.test("HTML open validates the actual local document and rejects unrelated targets", async () => {
  const folder = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(join(folder, "secret.txt"), "text");
    await Deno.mkdir(join(folder, "directory.html"));
    await Deno.symlink(join(folder, "secret.txt"), join(folder, "pretend.html"));
    for (
      const ref of [
        null,
        "",
        "javascript:evil.html",
        "https://example.com/a.html",
        "//remote/a.html",
        "file://remote/a.html",
        "secret.txt",
        "missing.html",
        "directory.html",
        "pretend.html",
        "a\0.html",
      ]
    ) {
      await assert.rejects(() =>
        openHtmlDocument(ref, folder, folder, {
          launch: () => {
            throw new Error("Must never launch");
          },
        }), HttpError);
    }
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});
Deno.test("HTML click launches its encoded file URL once through an argv-only desktop command", async () => {
  const folder = await Deno.makeTempDir();
  try {
    const file = join(folder, "report $(anything).html");
    await Deno.writeTextFile(file, "<!doctype html>");
    const commands: unknown[] = [];
    assert.deepEqual(
      await openHtmlDocument(file, folder, folder, {
        platform: "darwin",
        launch: (command) => {
          commands.push(command);
          return Promise.resolve(true);
        },
      }),
      { ok: true },
    );
    assert.deepEqual(commands, [{
      command: "/usr/bin/open",
      args: [pathToFileURL(await Deno.realPath(file)).href],
    }]);
    assert.equal(htmlOpenCommand(new URL("file:///tmp/a.html"), "linux").command, "xdg-open");
    await assert.rejects(
      () => openHtmlDocument(file, folder, folder, { launch: () => Promise.resolve(false) }),
      { status: 503 },
    );
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});
