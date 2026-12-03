import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Config {
  host: string;
  port: number;
  home: string;
  dataDir: string;
  root: string;
  codexBin: string;
}

export async function findCodex(): Promise<string> {
  const explicit = Deno.env.get("CODEX_BIN");
  if (explicit) return explicit;
  const paths = (Deno.env.get("PATH") ?? "").split(":");
  for (const path of paths) {
    const candidate = join(path, "codex");
    try {
      if ((await Deno.stat(candidate)).isFile) return candidate;
    } catch { /* next */ }
  }
  const home = Deno.env.get("HOME") ?? "";
  const versionOrder = new Intl.Collator("en", { numeric: true });
  for (
    const extensions of [".vscode/extensions", ".vscode-insiders/extensions", ".cursor/extensions"]
  ) {
    try {
      const entries = [];
      for await (const entry of Deno.readDir(join(home, extensions))) {
        if (entry.isDirectory && entry.name.startsWith("openai.chatgpt-")) entries.push(entry.name);
      }
      entries.sort((left, right) => versionOrder.compare(right, left));
      for (const entry of entries) {
        const arch = Deno.build.arch === "aarch64" ? "aarch64" : "x86_64";
        const platform = Deno.build.os === "darwin" ? "macos" : "linux";
        const path = join(home, extensions, entry, "bin", `${platform}-${arch}`, "codex");
        try {
          if ((await Deno.stat(path)).isFile) return path;
        } catch { /* next */ }
      }
    } catch { /* extensions optional */ }
  }
  throw new Error(
    "Codex was not found. Install Codex CLI, or set CODEX_BIN to its executable path.",
  );
}

export function listenAddress(): Pick<Config, "host" | "port"> {
  const host = Deno.env.get("CODICES_HOST") ?? "127.0.0.1";
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw new Error(
      "CODICES_HOST must be a loopback address. Use a local SSH tunnel for remote access.",
    );
  }
  const port = Number(Deno.env.get("CODICES_PORT") ?? "4310");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid CODICES_PORT");
  return { host, port };
}

export function localOrigin({ host, port }: Pick<Config, "host" | "port">): string {
  return `http://${host === "::1" ? "[::1]" : host}:${port}`;
}

export async function loadConfig(): Promise<Config> {
  const address = listenAddress();
  const home = Deno.env.get("HOME") ?? Deno.cwd();
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  return {
    ...address,
    home,
    root,
    dataDir: Deno.env.get("CODICES_DATA_DIR") ?? join(root, ".data"),
    codexBin: await findCodex(),
  };
}
