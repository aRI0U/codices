import assert from "node:assert/strict";
import { groupByCwd, workspaceLabel } from "../src/client/groups.ts";

Deno.test("chat groups use complete working-directory paths and keep stable visual order", () => {
  const chats = [
    { id: "first", cwd: "/projects/client" },
    { id: "other", cwd: "/projects/server" },
    { id: "related", cwd: "/projects/client" },
    { id: "same-name", cwd: "/archive/client" },
  ];
  const groups = groupByCwd(chats, (chat) => chat.cwd);
  assert.deepEqual(groups.map((group) => group.cwd), [
    "/projects/client",
    "/projects/server",
    "/archive/client",
  ]);
  assert.deepEqual(groups.map((group) => group.items.map((chat) => chat.id)), [
    ["first", "related"],
    ["other"],
    ["same-name"],
  ]);
  assert.deepEqual(chats.map((chat) => chat.id), ["first", "other", "related", "same-name"]);
});

Deno.test("folder labels add enough parent context to distinguish matching names", () => {
  const folders = ["/projects/client", "/archive/client", "/projects/server"];
  assert.equal(workspaceLabel(folders[0], folders), "projects/client");
  assert.equal(workspaceLabel(folders[1], folders), "archive/client");
  assert.equal(workspaceLabel(folders[2], folders), "server");
  assert.equal(workspaceLabel("/", ["/"]), "/");
});
