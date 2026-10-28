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
