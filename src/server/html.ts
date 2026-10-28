import { extname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HttpError } from "./bridge.ts";

export interface HtmlCommand {
  command: string;
  args: string[];
}
type Launcher = (command: HtmlCommand) => Promise<boolean>;

/** Resolve a mentioned document against its chat, without exposing filesystem files over HTTP. */
export async function resolveHtmlReference(
  reference: unknown,
  cwd: string,
  home: string,
): Promise<URL> {
  if (
    typeof reference !== "string" || !reference.trim() || reference.length > 16384 ||
    /[\0\r\n]/.test(reference)
  ) {
    throw new HttpError(400, "Choose a local HTML file mentioned in this chat.");
  }
  let input = reference.trim();
  if (input.startsWith("<") && input.endsWith(">")) input = input.slice(1, -1);
  let path: string;
  let search = "";
  let hash = "";
  if (/^file:/i.test(input)) {
    try {
      const url = new URL(input);
      if (url.host && url.host !== "localhost") throw new Error();
      path = fileURLToPath(url);
      search = url.search;
      hash = url.hash;
    } catch {
      throw new HttpError(400, "Only local file URLs can be opened here.");
    }
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(input) || input.startsWith("//")) {
      throw new HttpError(400, "This action opens local HTML files only.");
    }
    const match = input.match(/^(.*?\.html?)(?::\d+(?::\d+)?)?((?:\?[^#]*)?(?:#.*)?)$/i);
    if (!match) throw new HttpError(400, "Only .html and .htm documents can be opened.");
    path = match[1];
    const suffix = new URL(`file:///document.html${match[2]}`);
    search = suffix.search;
    hash = suffix.hash;
    try {
      path = decodeURIComponent(path);
    } catch {
      throw new HttpError(400, "The file path is not valid.");
    }
    if (path === "~" || path.startsWith("~/")) path = home + path.slice(1);
    if (!isAbsolute(path)) path = resolve(cwd, path);
  }
  path = path.replace(/(?<=\.html?)(?::\d+(?::\d+)?)$/i, "");
  if (![".html", ".htm"].includes(extname(path).toLowerCase())) {
    throw new HttpError(400, "Only .html and .htm documents can be opened.");
  }
  try {
    path = await Deno.realPath(path);
    if (!(await Deno.stat(path)).isFile) throw new Error();
    if (![".html", ".htm"].includes(extname(path).toLowerCase())) {
      throw new HttpError(400, "The link does not point to an HTML document.");
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(404, "This HTML file does not exist or is not accessible on this machine.");
  }
  const url = pathToFileURL(path);
  url.search = search;
  url.hash = hash;
  return url;
}
export function htmlOpenCommand(url: URL, platform: string): HtmlCommand {
  if (platform === "darwin") return { command: "/usr/bin/open", args: [url.href] };
  if (platform === "linux") return { command: "xdg-open", args: [url.href] };
  throw new HttpError(501, "Opening local HTML documents is supported on macOS and Linux.");
}
const launch: Launcher = async ({ command, args }) =>
  (await new Deno.Command(command, {
    args,
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).output()).success;
export async function openHtmlDocument(
  reference: unknown,
  cwd: string,
  home: string,
  options: { platform?: string; launch?: Launcher } = {},
): Promise<{ ok: true }> {
  const url = await resolveHtmlReference(reference, cwd, home);
  const command = htmlOpenCommand(url, options.platform ?? Deno.build.os);
  try {
    if (!await (options.launch ?? launch)(command)) throw new Error();
  } catch {
    throw new HttpError(
      503,
      "Could not open this HTML file. Check your default browser and try again.",
    );
  }
  return { ok: true };
}
