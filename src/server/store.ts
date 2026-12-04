import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import { APPROVAL_MODES } from "../shared/permissions.ts";
import type { ApprovalMode, ChatProfile } from "../shared/types.ts";

const MAX_PROFILE_FILE_BYTES = 16 * 1024 * 1024;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validProfile(value: unknown): boolean {
  const profile = object(value);
  return !!profile &&
    (profile.model === null || typeof profile.model === "string") &&
    (profile.effort === null || typeof profile.effort === "string") &&
    // Older profiles only stored model and effort and inherit runtime permissions.
    (profile.approvalMode === undefined ||
      APPROVAL_MODES.has(profile.approvalMode as ApprovalMode));
}

export class ProfileStore {
  #profiles: Record<string, ChatProfile> = {};
  #writes: Promise<void> = Promise.resolve();
  constructor(private directory: string) {}
  async load() {
    let file: FileHandle | undefined;
    try {
      file = await open(
        join(this.directory, "profiles.json"),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const info = await file.stat();
      const owner = Deno.uid();
      if (
        !info.isFile() || info.size > MAX_PROFILE_FILE_BYTES ||
        (owner !== null && info.uid !== owner) || (info.mode & 0o022) !== 0
      ) {
        throw new Error(
          "Profiles must be a regular file owned and writable only by the current user",
        );
      }
      const bytes = new Uint8Array(info.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== info.size || (await file.stat()).mtimeMs !== info.mtimeMs) {
        throw new Error("Profiles changed while being read");
      }
      const value = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, length),
      )));
      const profiles = object(value?.profiles);
      if (value?.version !== 1 || !profiles || !Object.values(profiles).every(validProfile)) {
        throw new Error("Invalid profile store");
      }
      this.#profiles = profiles as Record<string, ChatProfile>;
    } catch (error) {
      if (
        !file && error && typeof error === "object" && "code" in error && error.code === "ENOENT"
      ) {
        return;
      }
      throw new Error(
        "Could not load Codices profiles. Check profiles.json in your state directory and reconnect.",
        { cause: error },
      );
    } finally {
      await file?.close();
    }
  }
  get(id: string): ChatProfile | undefined {
    return Object.hasOwn(this.#profiles, id) ? { ...this.#profiles[id] } : undefined;
  }
  async set(id: string, profile: ChatProfile | undefined) {
    const write = this.#writes.catch(() => {}).then(async () => {
      const next = profile === undefined
        ? { ...this.#profiles }
        : { ...this.#profiles, [id]: profile };
      if (profile === undefined) delete next[id];
      const bytes = new TextEncoder().encode(
        JSON.stringify({ version: 1, profiles: next }, null, 2) + "\n",
      );
      if (bytes.length > MAX_PROFILE_FILE_BYTES) throw new Error("Codices profile store is full");
      await Deno.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const target = join(this.directory, "profiles.json");
      const temp = `${target}.${crypto.randomUUID()}.tmp`;
      try {
        await Deno.writeFile(temp, bytes, { createNew: true, mode: 0o600 });
        await Deno.rename(temp, target);
        this.#profiles = next;
      } finally {
        try {
          await Deno.remove(temp);
        } catch { /* renamed or absent */ }
      }
    });
    this.#writes = write;
    await write;
  }
}
