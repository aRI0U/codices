import { join } from "node:path";
import type { ChatProfile } from "../shared/types.ts";

export class ProfileStore {
  #profiles: Record<string, ChatProfile> = {};
  #writes: Promise<void> = Promise.resolve();
  constructor(private directory: string) {}
  async load() {
    try {
      const value = JSON.parse(await Deno.readTextFile(join(this.directory, "profiles.json")));
      if (value.version !== 1 || !value.profiles || typeof value.profiles !== "object") {
        throw new Error("Invalid profile store");
      }
      this.#profiles = value.profiles;
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  get(id: string): ChatProfile | undefined {
    return this.#profiles[id] ? { ...this.#profiles[id] } : undefined;
  }
  async set(id: string, profile: ChatProfile) {
    const write = this.#writes.catch(() => {}).then(async () => {
      const next = { ...this.#profiles, [id]: profile };
      await Deno.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const target = join(this.directory, "profiles.json");
      const temp = `${target}.${crypto.randomUUID()}.tmp`;
      try {
        await Deno.writeTextFile(
          temp,
          JSON.stringify({ version: 1, profiles: next }, null, 2) + "\n",
          { mode: 0o600 },
        );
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
