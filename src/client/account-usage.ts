import { useSyncExternalStore } from "react";
import type { BillingSummary, ServerEvent } from "../shared/types.ts";
import { api } from "./api.ts";

interface Snapshot {
  account: BillingSummary | null;
  error: string;
}
let snapshot: Snapshot = { account: null, error: "" };
let fetched = 0;
let flight: Promise<void> | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
function publish(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}
function read(force = false): Promise<void> {
  if (flight) return flight;
  if (!force && Date.now() - fetched < 60000) return Promise.resolve();
  flight = api<BillingSummary>("/billing").then((account) => {
    fetched = Date.now();
    publish({ account, error: "" });
  }).catch((error) => {
    fetched = Date.now();
    publish({ ...snapshot, error: error instanceof Error ? error.message : String(error) });
  }).finally(() => {
    flight = null;
  });
  return flight;
}
function notification(event: Event) {
  const data = (event as CustomEvent<Extract<ServerEvent, { type: "notification" }>>).detail;
  if (data.method !== "account/rateLimits/updated") return;
  // The backend has already cached this notification. One shared read updates every pane.
  fetched = 0;
  if (flight) flight.then(() => read(true));
  else read(true);
}
function visible() {
  if (!document.hidden) read();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    read();
    timer = setInterval(visible, 60000);
    document.addEventListener("visibilitychange", visible);
    globalThis.addEventListener("codices:usage", notification);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      globalThis.removeEventListener("codices:usage", notification);
    }
  };
}
const getSnapshot = () => snapshot;
const refreshAccount = () => read(true);
export function useAccountUsage() {
  const value = useSyncExternalStore(subscribe, getSnapshot);
  return { ...value, refresh: refreshAccount };
}
