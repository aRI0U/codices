import { isAbsolute } from "node:path";
import { HttpError } from "./bridge.ts";

export interface EditorCommand {
  command: string;
  args: string[];
}

type EditorLauncher = (command: EditorCommand) => Promise<boolean>;

/** Keep folder paths as individual arguments; a shell never evaluates their contents. */
export function buildEditorCommand(folder: string, platform: string): EditorCommand {
  if (platform === "darwin") {
    return { command: "open", args: ["-b", "com.microsoft.VSCode", folder] };
  }
  if (platform === "linux") {
    return { command: "code", args: ["--reuse-window", folder] };
  }
  throw new HttpError(501, "Opening VS Code is supported on macOS and Linux.");
}

const launchEditor: EditorLauncher = async ({ command, args }) => {
  const output = await new Deno.Command(command, {
    args,
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).output();
  return output.success;
};

/** Called only by an explicit editor-open action, never while loading or creating a chat. */
export async function openInVSCode(
  input: unknown,
  options: { platform?: string; launch?: EditorLauncher } = {},
): Promise<{ ok: true }> {
  if (typeof input !== "string" || !isAbsolute(input) || input.includes("\0")) {
    throw new HttpError(400, "Choose an absolute workspace folder to open in VS Code.");
  }
  let folder: string;
  try {
    folder = await Deno.realPath(input);
    if (!(await Deno.stat(folder)).isDirectory) throw new Error("Not a folder");
  } catch {
    throw new HttpError(400, "The workspace folder does not exist or is not accessible.");
  }
  const platform = options.platform ?? Deno.build.os;
  const command = buildEditorCommand(folder, platform);
  try {
    if (!await (options.launch ?? launchEditor)(command)) throw new Error("Editor failed");
  } catch {
    const instruction = platform === "darwin"
      ? "Install Visual Studio Code and try again."
      : "Install Visual Studio Code and make its code command available.";
    throw new HttpError(503, `Could not open VS Code. ${instruction}`, "editor_unavailable");
  }
  return { ok: true };
}
