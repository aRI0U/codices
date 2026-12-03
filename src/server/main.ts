import { loadConfig, localOrigin } from "./config.ts";
import { Bridge } from "./bridge.ts";
import { createHandler } from "./http.ts";

const config = await loadConfig();
const bridge = new Bridge(config);
const shutdownController = new AbortController();
const server = Deno.serve({
  hostname: config.host,
  port: config.port,
  onListen: () => console.log(`Codices → ${localOrigin(config)}`),
}, createHandler(bridge, shutdownController.signal));
// Keep a credit-counter baseline while the app runs, including when the billing panel is closed.
// billing() shares a one-minute cache with the existing footer reads and account notifications.
const sampleBilling = () => {
  if (bridge.status.status === "ready") bridge.billing().catch(() => {});
};
const billingTimer = setInterval(sampleBilling, 60000);
bridge.initialize().then(() => {
  sampleBilling();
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
  clearInterval(billingTimer);
  // End long-lived SSE requests before waiting for HTTP shutdown.
  bridge.emit({ type: "connection", status: "error", error: "Codices is restarting" });
  shutdownController.abort();
  const forced = setTimeout(() => Deno.exit(0), 5000);
  await bridge.rpc.close();
  await server.shutdown();
  clearTimeout(forced);
  Deno.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) Deno.addSignalListener(signal, shutdown);
await server.finished;
