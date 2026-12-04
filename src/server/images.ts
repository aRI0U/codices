import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { TranscriptImage } from "../shared/images.ts";
import { HttpError } from "./bridge.ts";
import { SECURITY_HEADERS } from "./security.ts";

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const decoder = new TextDecoder();
const IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
  "image/svg+xml",
]);
const IMAGE_CSP =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function imageMime(bytes: Uint8Array): string | null {
  const starts = (...signature: number[]) =>
    signature.every((value, index) => bytes[index] === value);
  if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
  if (starts(255, 216, 255)) return "image/jpeg";
  const prefix = decoder.decode(bytes.subarray(0, 64));
  if (/^GIF8[79]a/.test(prefix)) return "image/gif";
  if (prefix.startsWith("RIFF") && prefix.slice(8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 14 && prefix.startsWith("BM")) return "image/bmp";
  if (prefix.slice(4, 8) === "ftyp" && /avif|avis/.test(prefix.slice(8))) return "image/avif";
  const svgPrefix = decoder.decode(bytes.subarray(0, 16384)).replace(/^\uFEFF/, "").trimStart();
  const preamble = /^(?:(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+svg\s+[^\[>]*>)\s*)*/i;
  if (/^<svg(?:\s|>)/i.test(svgPrefix.replace(preamble, ""))) return "image/svg+xml";
  return null;
}

function validateImage(bytes: Uint8Array, declaredMime?: string) {
  if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(413, "This image is larger than 32 MiB.");
  const mime = imageMime(bytes);
  if (!mime || (declaredMime && mime !== declaredMime)) {
    throw new HttpError(415, "This file is not a supported image.");
  }
  return { bytes, mime };
}

/** Read only an image source already identified in a real transcript item. */
export async function readImage(
  source: string,
  cwd: string,
  home: string,
  kind: TranscriptImage["kind"] = "attachment",
): Promise<{ bytes: Uint8Array; mime: string }> {
  if (/^data:/i.test(source)) {
    const match = source.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]*)$/i);
    const mime = match?.[1].toLowerCase().replace("image/jpg", "image/jpeg");
    if (!match || !mime || !IMAGE_MIMES.has(mime)) {
      throw new HttpError(415, "This image encoding is not supported.");
    }
    if (match[2].length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
      throw new HttpError(413, "This image is larger than 32 MiB.");
    }
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0));
    } catch {
      throw new HttpError(415, "This image data is not valid.");
    }
    return validateImage(bytes, mime);
  }
  if (!source.trim() || source.length > 16384 || /[\0\r\n]/.test(source)) {
    throw new HttpError(400, "This image path is not valid.");
  }
  let path: string;
  if (/^file:/i.test(source)) {
    try {
      const url = new URL(source);
      if (url.host && url.host !== "localhost") throw new Error();
      path = fileURLToPath(url);
    } catch {
      throw new HttpError(400, "Only local image files can be previewed.");
    }
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(source) || source.startsWith("//")) {
      throw new HttpError(400, "Remote images are opened as links.");
    }
    path = source;
    if (kind === "markdown") {
      try {
        path = decodeURIComponent(path.split(/[?#]/, 1)[0]);
      } catch {
        throw new HttpError(400, "This image path is not valid.");
      }
    }
    if (path.startsWith("~/")) path = home + path.slice(1);
    if (!isAbsolute(path)) path = resolve(cwd, path);
  }
  let file: Deno.FsFile;
  try {
    if (kind !== "attachment") {
      const workspace = await Deno.realPath(cwd);
      path = await Deno.realPath(path);
      const fromWorkspace = relative(workspace, path);
      if (
        fromWorkspace === ".." || fromWorkspace.startsWith(`..${sep}`) ||
        isAbsolute(fromWorkspace)
      ) {
        throw new HttpError(
          403,
          "Markdown and tool result images must be inside this chat's workspace.",
        );
      }
    }
    if (!(await Deno.stat(path)).isFile) throw new Error();
    file = await Deno.open(path, { read: true });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(404, "This image file is no longer available on this machine.");
  }
  try {
    const info = await file.stat();
    if (!info.isFile) throw new HttpError(404, "This image file is no longer available.");
    if (info.size > MAX_IMAGE_BYTES) throw new HttpError(413, "This image is larger than 32 MiB.");
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const buffer = new Uint8Array(Math.min(65536, MAX_IMAGE_BYTES - total + 1));
      const length = await file.read(buffer);
      if (length === null) break;
      total += length;
      if (total > MAX_IMAGE_BYTES) throw new HttpError(413, "This image is larger than 32 MiB.");
      chunks.push(buffer.subarray(0, length));
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return validateImage(bytes);
  } finally {
    file.close();
  }
}

export function imageResponse(image: { bytes: Uint8Array; mime: string }, head = false): Response {
  return new Response(head ? null : image.bytes.slice(), {
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": image.mime,
      "Content-Length": String(image.bytes.length),
      "Content-Disposition": "inline",
      // An SVG must stay inert even if opened as a full document in a separate window.
      "Content-Security-Policy": IMAGE_CSP,
    },
  });
}
