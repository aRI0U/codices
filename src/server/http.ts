import { extname, resolve, sep } from "node:path";
import { Bridge, HttpError } from "./bridge.ts";
import { listFolders, nativeFolderPicker } from "./folders.ts";
import { openInVSCode } from "./editor.ts";
import { openHtmlDocument } from "./html.ts";
import { imageResponse, readImage } from "./images.ts";
import { json, jsonBody, SECURITY_HEADERS, validateRequest } from "./security.ts";
import { RpcError } from "./rpc.ts";
import type { ServerEvent } from "../shared/types.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".map": "application/json",
};
// Match the JSONL transport budget so a single live attachment can still fit.
const EVENT_BUFFER_BYTES = 64 * 1024 * 1024;
export function createHandler(bridge: Bridge, shutdown?: AbortSignal) {
  return async (request: Request): Promise<Response> => {
    try {
      validateRequest(request, bridge.config, Deno.env.get("CODICES_DEV") === "1");
      const url = new URL(request.url);
      const path = url.pathname;
      if (request.method === "GET" && path === "/api/health") {
        return json(
          { ok: bridge.status.status === "ready", connection: bridge.status.status },
          bridge.status.status === "ready" ? 200 : 503,
        );
      }
      if (request.method === "GET" && path === "/api/bootstrap") return json(bridge.bootstrap());
      if (request.method === "POST" && path === "/api/reconnect") {
        await jsonBody(request);
        await bridge.connect();
        return json(bridge.bootstrap());
      }
      if (request.method === "GET" && path === "/api/events") {
        const signal = shutdown ? AbortSignal.any([request.signal, shutdown]) : request.signal;
        return events(signal, bridge);
      }
      if (request.method === "GET" && path === "/api/billing") return json(await bridge.billing());
      if (request.method === "GET" && path === "/api/billing/history") {
        return json(await bridge.billingHistory());
      }
      if (request.method === "GET" && path === "/api/threads") {
        return json(await bridge.list(url.searchParams));
      }
      if (request.method === "POST" && path === "/api/threads") {
        return json(await bridge.create(await jsonBody(request)), 201);
      }
      if (request.method === "GET" && path === "/api/folders") {
        return json(await listFolders(url.searchParams.get("path"), bridge.config.home));
      }
      if (request.method === "POST" && path === "/api/folder-picker") {
        await jsonBody(request);
        return json(await nativeFolderPicker());
      }
      if (request.method === "POST" && path === "/api/open-vscode") {
        return json(await openInVSCode((await jsonBody(request)).cwd));
      }
      if (request.method === "POST" && path === "/api/open-html") {
        const body = await jsonBody(request);
        if (typeof body.threadId !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(body.threadId)) {
          throw new HttpError(400, "Choose a chat for this HTML document.");
        }
        bridge.ready();
        const { thread } = await bridge.rpc.call<{ thread: { cwd: string } }>("thread/read", {
          threadId: body.threadId,
          includeTurns: false,
        });
        return json(await openHtmlDocument(body.path, thread.cwd, bridge.config.home));
      }
      const match = path.match(
        /^\/api\/threads\/([a-zA-Z0-9_-]{1,200})(?:\/(profile|turns|steer|interrupt|rename|archive|usage|images))?$/,
      );
      if (match) {
        const [, id, action] = match;
        if (request.method === "GET" && !action) return json(await bridge.read(id));
        if (request.method === "GET" && action === "usage") return json(await bridge.usage(id));
        if (["GET", "HEAD"].includes(request.method) && action === "images") {
          const itemId = url.searchParams.get("itemId") ?? "";
          const index = url.searchParams.get("index") ?? "";
          if (!/^\d{1,3}$/.test(index)) {
            throw new HttpError(400, "Choose an image from this conversation.");
          }
          const image = await bridge.imageSource(id, itemId, Number(index));
          const loaded = await readImage(
            image.source,
            image.cwd,
            bridge.config.home,
            image.kind,
          );
          return imageResponse(loaded, request.method === "HEAD");
        }
        if (request.method === "PATCH" && action === "profile") {
          return json(await bridge.setProfile(id, await jsonBody(request)));
        }
        if (request.method === "POST") {
          const body = await jsonBody(request);
          if (action === "turns") return json(await bridge.turn(id, body));
          if (action === "steer") return json(await bridge.steer(id, body));
          if (action === "interrupt") return json(await bridge.interrupt(id, body));
          if (action === "rename") return json(await bridge.rename(id, body));
          if (action === "archive") return json(await bridge.archive(id));
        }
      }
      const answer = path.match(/^\/api\/requests\/([a-zA-Z0-9_-]{1,200})$/);
      if (request.method === "POST" && answer) {
        return json(await bridge.answer(answer[1], await jsonBody(request)));
      }
      if (path.startsWith("/api/")) return json({ error: "Endpoint not found" }, 404);
      if (!["GET", "HEAD"].includes(request.method)) {
        return json({ error: "Method not allowed" }, 405);
      }
      return await staticFile(request, bridge.config.root, path);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message, code: error.code }, error.status);
      }
      if (error instanceof RpcError) {
        const status = /not found|no rollout|does not exist|unknown thread/i.test(error.message)
          ? 404
          : /active|busy|lock|writer/i.test(error.message)
          ? 409
          : 502;
        return json({ error: error.message, code: "codex_error" }, status);
      }
      return json({
        error: error instanceof Error ? error.message : "An unexpected error occurred",
      }, 500);
    }
  };
}
function events(signal: AbortSignal, bridge: Bridge): Response {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueue = (bytes: Uint8Array) => {
        const remaining = controller.desiredSize;
        if (remaining === null) return;
        if (bytes.byteLength > remaining) {
          cleanup();
          controller.error(new Error("The event stream fell behind"));
          return;
        }
        controller.enqueue(bytes);
      };
      const write = (event: ServerEvent) => {
        enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      const heartbeat = setInterval(() => {
        enqueue(encoder.encode(": keepalive\n\n"));
      }, 15000);
      cleanup = () => {
        clearInterval(heartbeat);
        bridge.listeners.delete(write);
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        try {
          controller.close();
        } catch { /* closed */ }
      };
      signal.addEventListener("abort", abort, { once: true });
      bridge.listeners.add(write);
      write({ type: "connection", ...bridge.status });
      for (const pending of bridge.requests.values()) write({ type: "request", request: pending });
      if (signal.aborted) abort();
    },
    cancel() {
      cleanup();
    },
  }, new ByteLengthQueuingStrategy({ highWaterMark: EVENT_BUFFER_BYTES }));
  return new Response(stream, {
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
async function staticFile(request: Request, root: string, inputPath: string): Promise<Response> {
  const dist = resolve(root, "dist");
  let path: string;
  try {
    path = resolve(dist, `.${decodeURIComponent(inputPath)}`);
  } catch {
    return json({ error: "Invalid path" }, 400);
  }
  if (path !== dist && !path.startsWith(dist + sep)) return json({ error: "Not found" }, 404);
  if (!extname(path)) path = resolve(dist, "index.html");
  try {
    const canonicalDist = await Deno.realPath(dist);
    const canonical = await Deno.realPath(path);
    if (!canonical.startsWith(canonicalDist + sep)) return json({ error: "Not found" }, 404);
    const bytes = await Deno.readFile(canonical);
    return new Response(request.method === "HEAD" ? null : bytes, {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": MIME[extname(path)] ?? "application/octet-stream",
      },
    });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return json(
        { error: "App bundle not found. Run deno task build before deno task start." },
        inputPath === "/" ? 503 : 404,
      );
    }
    throw error;
  }
}
