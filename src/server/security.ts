import { HttpError } from "./bridge.ts";
import type { Config } from "./config.ts";

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
export function validateRequest(
  request: Request,
  config: Pick<Config, "port" | "host">,
  development = false,
) {
  const localHosts = new Set([
    `127.0.0.1:${config.port}`,
    `localhost:${config.port}`,
    `[::1]:${config.port}`,
  ]);
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (!localHosts.has(host.toLowerCase())) {
    throw new HttpError(403, "Only local connections are accepted");
  }
  const origin = request.headers.get("origin");
  const allowed = new Set([...localHosts].map((h) => `http://${h}`));
  if (development) {
    for (const h of ["127.0.0.1", "localhost", "[::1]"]) allowed.add(`http://${h}:4311`);
  }
  if (origin && !allowed.has(origin)) {
    throw new HttpError(403, "Cross-origin requests are not allowed");
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    throw new HttpError(403, "Cross-site requests are not allowed");
  }
  if (!["GET", "HEAD", "POST", "PATCH"].includes(request.method)) {
    throw new HttpError(405, "Method not allowed");
  }
  if (
    ["POST", "PATCH"].includes(request.method) &&
    request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !==
      "application/json"
  ) {
    throw new HttpError(415, "Use application/json for this request");
  }
}
export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const limit = 1024 * 1024;
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > limit) throw new HttpError(413, "Request body is too large");
  const reader = request.body?.getReader();
  if (!reader) return {};
  let total = 0;
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel();
        throw new HttpError(413, "Request body is too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  try {
    const body = JSON.parse(text || "{}");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, "Invalid JSON object");
  }
}
export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}
