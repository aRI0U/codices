import assert from "node:assert/strict";
import { groupByCwd, moveChat, moveWorkspace, workspaceLabel } from "../src/client/groups.ts";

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

const panels = () => [
  { id: "client-one", cwd: "/projects/client", width: 420 },
  { id: "server-one", cwd: "/projects/server", width: 500 },
  { id: "client-two", cwd: "/projects/client", width: 380 },
  { id: "archive-one", cwd: "/archive/client", width: 450 },
  { id: "client-three", cwd: "/projects/client", width: 600 },
];
type Panel = ReturnType<typeof panels>[number];
const cwdOf = (panel: Panel) => panel.cwd;
const ids = (items: readonly Panel[]) => items.map((panel) => panel.id);

Deno.test("moving chats before and after siblings preserves grouped layout and panel state", () => {
  const original = panels();
  const moved = moveChat(original, "client-three", "client-one", "before", cwdOf);
  assert.deepEqual(ids(moved), [
    "client-three",
    "client-one",
    "client-two",
    "server-one",
    "archive-one",
  ]);
  assert.equal(moved[0], original[4], "Moving keeps the original panel object and width");
  assert.equal(moved[0].width, 600);
  assert.deepEqual(original, panels(), "A move must not mutate the saved input layout");

  const movedBack = moveChat(moved, "client-three", "client-two", "after", cwdOf);
  assert.deepEqual(ids(movedBack), [
    "client-one",
    "client-two",
    "client-three",
    "server-one",
    "archive-one",
  ]);
  assert.equal(movedBack[2], original[4]);
});

Deno.test("chat drops cannot cross folders, target loading chats, or use ambiguous IDs", () => {
  const original = panels();
  for (
    const [source, target] of [
      ["client-one", "archive-one"],
      ["server-one", "client-two"],
      ["client-one", "missing"],
      ["missing", "client-one"],
      ["client-one", "client-one"],
    ]
  ) {
    assert.deepEqual(moveChat(original, source, target, "after", cwdOf), original);
  }
  const unknown = [{ id: "loading-one", cwd: "", width: 420 }, {
    id: "loading-two",
    cwd: "",
    width: 500,
  }];
  assert.deepEqual(moveChat(unknown, "loading-one", "loading-two", "after", cwdOf), unknown);

  const duplicate = [...original, { ...original[0] }];
  assert.deepEqual(moveChat(duplicate, "client-one", "client-two", "after", cwdOf), duplicate);
  assert.deepEqual(moveChat(duplicate, "client-two", "client-one", "before", cwdOf), duplicate);
});

Deno.test("moving folders preserves each folder's chats and distinguishes matching basenames", () => {
  const original = panels();
  const moved = moveWorkspace(original, "/archive/client", "/projects/client", "before", cwdOf);
  assert.deepEqual(ids(moved), [
    "archive-one",
    "client-one",
    "client-two",
    "client-three",
    "server-one",
  ]);
  assert.equal(moved[0], original[3]);
  assert.equal(moved[1], original[0]);
  assert.deepEqual(original, panels());

  const movedAfter = moveWorkspace(moved, "/projects/client", "/projects/server", "after", cwdOf);
  assert.deepEqual(ids(movedAfter), [
    "archive-one",
    "server-one",
    "client-one",
    "client-two",
    "client-three",
  ]);
  assert.equal(movedAfter[4], original[4]);
});

Deno.test("invalid folder drops leave the original order intact", () => {
  const original = panels();
  for (
    const [source, target] of [
      ["", "/projects/client"],
      ["/projects/client", ""],
      ["/missing", "/projects/client"],
      ["/projects/client", "/missing"],
      ["/projects/client", "/projects/client"],
    ]
  ) {
    assert.deepEqual(moveWorkspace(original, source, target, "before", cwdOf), original);
  }
});
