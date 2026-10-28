import { dirname, join, resolve } from "node:path";
import type { FolderListing } from "../shared/types.ts";
import { HttpError } from "./bridge.ts";

async function gitOutput(path: string, args: string[]): Promise<string | null> {
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command("git", {
      args: ["-C", path, ...args],
      stdout: "piped",
      stderr: "null",
      stdin: "null",
    }).spawn();
  } catch {
    return null;
  }
  const timer = setTimeout(() => {
    try {
      child.kill();
    } catch { /* done */ }
  }, 2500);
  try {
    const result = await child.output();
    return result.success ? new TextDecoder().decode(result.stdout).trim() : null;
  } finally {
    clearTimeout(timer);
  }
}
export async function listFolders(input: string | null, home: string): Promise<FolderListing> {
  const expanded = input?.startsWith("~") ? home + input.slice(1) : input;
  const path = resolve(expanded || home);
  try {
    if (!(await Deno.stat(path)).isDirectory) throw new Error();
  } catch {
    throw new HttpError(404, "Folder not found or not accessible");
  }
  const directories: FolderListing["directories"] = [];
  try {
    for await (const entry of Deno.readDir(path)) {
      if (entry.name.startsWith(".")) continue;
      const childPath = join(path, entry.name);
      let isDirectory = entry.isDirectory;
      if (entry.isSymlink) {
        try {
          isDirectory = (await Deno.stat(childPath)).isDirectory;
        } catch {
          continue;
        }
      }
      if (isDirectory) {
        let git = false;
        try {
          await Deno.stat(join(childPath, ".git"));
          git = true;
        } catch { /* not repo root */ }
        directories.push({ name: entry.name, path: childPath, git });
      }
    }
  } catch {
    throw new HttpError(403, "This folder cannot be listed");
  }
  directories.sort((a, b) => Number(b.git) - Number(a.git) || a.name.localeCompare(b.name));
  const [root, branch] = await Promise.all([
    gitOutput(path, ["rev-parse", "--show-toplevel"]),
    gitOutput(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  return {
    path,
    parent: dirname(path) === path ? null : dirname(path),
    directories,
    git: root ? { root, branch: branch ?? "detached HEAD" } : null,
  };
}
export async function nativeFolderPicker(): Promise<{ path: string | null }> {
  let command: Deno.Command;
  if (Deno.build.os === "darwin") {
    command = new Deno.Command("osascript", {
      args: [
        "-e",
        'try\nreturn POSIX path of (choose folder with prompt "Choose a workspace for Codices")\non error number -128\nreturn ""\nend try',
      ],
      stdout: "piped",
      stderr: "piped",
      stdin: "null",
    });
  } else if (Deno.build.os === "linux") {
    command = new Deno.Command("zenity", {
      args: ["--file-selection", "--directory", "--title=Choose a workspace for Codices"],
      stdout: "piped",
      stderr: "piped",
      stdin: "null",
    });
  } else throw new HttpError(501, "Use the folder browser on this platform");
  try {
    const result = await command.output();
    if (!result.success) throw new Error();
    const path = new TextDecoder().decode(result.stdout).trim();
    return { path: path || null };
  } catch {
    throw new HttpError(503, "Native picker is unavailable. Use the folder browser instead.");
  }
}
