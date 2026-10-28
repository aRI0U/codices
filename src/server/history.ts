import { isAbsolute } from "node:path";

export const MAX_EMPTY_ROLLOUT_BYTES = 1024 * 1024;

/** Prove an unstarted chat contains only its own session header, without interpreting history. */
export async function isHeaderOnlyRollout(path: unknown, threadId: string): Promise<boolean> {
  if (
    typeof path !== "string" || !isAbsolute(path) || path.length > 16384 ||
    /[\0\r\n]/.test(path)
  ) return false;
  let file: Deno.FsFile | undefined;
  try {
    file = await Deno.open(path, { read: true });
    const before = await file.stat();
    if (!before.isFile || !before.size || before.size > MAX_EMPTY_ROLLOUT_BYTES) return false;
    const bytes = new Uint8Array(MAX_EMPTY_ROLLOUT_BYTES + 1);
    let length = 0;
    while (length <= MAX_EMPTY_ROLLOUT_BYTES) {
      const count = await file.read(bytes.subarray(length));
      if (count === null) break;
      length += count;
    }
    if (length > MAX_EMPTY_ROLLOUT_BYTES) return false;
    const after = await file.stat();
    if (
      before.size !== length || after.size !== length ||
      before.mtime?.getTime() !== after.mtime?.getTime()
    ) return false;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
    const rows = text.split(/\r?\n/).filter((line) => line.trim());
    if (rows.length !== 1) return false;
    const header = JSON.parse(rows[0]);
    return header?.type === "session_meta" && header.payload?.id === threadId;
  } catch {
    return false;
  } finally {
    file?.close();
  }
}
