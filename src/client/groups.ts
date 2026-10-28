/** Keep folder identity as the full cwd; equal folder names may be different workspaces. */
export function groupByCwd<T>(items: readonly T[], cwdOf: (item: T) => string) {
  const groups = new Map<string, { cwd: string; items: T[] }>();
  for (const item of items) {
    const cwd = cwdOf(item);
    let group = groups.get(cwd);
    if (!group) {
      group = { cwd, items: [] };
      groups.set(cwd, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

export type DropEdge = "before" | "after";

/** Reorder one chat inside its folder without changing folder identity or panel state. */
export function moveChat<T extends { id: string }>(
  items: readonly T[],
  sourceId: string,
  targetId: string,
  edge: DropEdge,
  cwdOf: (item: T) => string,
): T[] {
  if (sourceId === targetId) return [...items];
  const sources = items.filter((item) => item.id === sourceId);
  const targets = items.filter((item) => item.id === targetId);
  if (sources.length !== 1 || targets.length !== 1) return [...items];
  const cwd = cwdOf(sources[0]);
  if (!cwd || cwd !== cwdOf(targets[0])) return [...items];

  const groups = groupByCwd(items, cwdOf);
  const group = groups.find((group) => group.cwd === cwd)!;
  const sourceIndex = group.items.findIndex((item) => item.id === sourceId);
  const [source] = group.items.splice(sourceIndex, 1);
  const targetIndex = group.items.findIndex((item) => item.id === targetId);
  group.items.splice(targetIndex + (edge === "after" ? 1 : 0), 0, source);
  return groups.flatMap((group) => group.items);
}

/** Move a whole folder group while keeping its chats together and in their current order. */
export function moveWorkspace<T>(
  items: readonly T[],
  sourceCwd: string,
  targetCwd: string,
  edge: DropEdge,
  cwdOf: (item: T) => string,
): T[] {
  if (!sourceCwd || !targetCwd || sourceCwd === targetCwd) return [...items];
  const groups = groupByCwd(items, cwdOf);
  const sourceIndex = groups.findIndex((group) => group.cwd === sourceCwd);
  if (sourceIndex < 0 || !groups.some((group) => group.cwd === targetCwd)) return [...items];
  const [source] = groups.splice(sourceIndex, 1);
  const targetIndex = groups.findIndex((group) => group.cwd === targetCwd);
  groups.splice(targetIndex + (edge === "after" ? 1 : 0), 0, source);
  return groups.flatMap((group) => group.items);
}

/** Add only enough parent path to distinguish folders with the same name. */
export function workspaceLabel(cwd: string, allCwds: readonly string[]): string {
  const parts = cwd.split("/").filter(Boolean);
  if (!parts.length) return cwd || "Loading workspace…";
  for (let length = 1; length <= parts.length; length++) {
    const label = parts.slice(-length).join("/");
    if (
      !allCwds.some((other) =>
        other !== cwd && other.split("/").filter(Boolean).slice(-length).join("/") === label
      )
    ) return label;
  }
  return cwd;
}
