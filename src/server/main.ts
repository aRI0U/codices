import { loadConfig } from "./config.ts";
import { Bridge } from "./bridge.ts";
import { createHandler } from "./http.ts";

const config = await loadConfig();
const bridge = new Bridge(config);
const server = Deno.serve({
  hostname: config.host,
  port: config.port,
  onListen: () => console.log(`Codices → http://${config.host}:${config.port}`),
}, createHandler(bridge));
bridge.initialize().then(() => {
  console.log(
    bridge.status.status === "ready"
      ? "Codex connected. Existing chats are ready."
      : `Codex connection error: ${bridge.status.error}`,
  );
}).catch((error) => {
  bridge.status = { status: "error", error: error.message };
  bridge.emit({ type: "connection", ...bridge.status });
});
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  // Close SSE streams before waiting for HTTP shutdown; no request may block service termination.
  bridge.emit({ type: "connection", status: "error", error: "Codices is restarting" });
  const forced = setTimeout(() => Deno.exit(0), 5000);
  await bridge.rpc.close();
  await server.shutdown();
  clearTimeout(forced);
  Deno.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) Deno.addSignalListener(signal, shutdown);
await server.finished;
