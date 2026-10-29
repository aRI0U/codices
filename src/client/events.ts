import type { ChatState, ThreadDetail, TranscriptItem, Turn } from "../shared/types.ts";

export function titleOf(thread: { name?: string | null; preview: string }): string {
  return thread.name?.trim() || thread.preview?.trim().split("\n")[0]?.slice(0, 80) ||
    "Untitled chat";
}
export function folderName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) || path;
}
export function stateOf(detail?: ThreadDetail): ChatState {
  if (!detail) return "idle";
  if (detail.requests.length) return "waiting";
  const last = detail.thread.turns.at(-1);
  if (detail.mode === "external" && last?.status === "inProgress") return "external";
  const status = detail.thread.status;
  if (status?.type === "systemError") return "failed";
  if (status?.type === "active") {
    if (status.activeFlags?.some((flag) => /waiting|approval|input/i.test(flag))) return "waiting";
    return "working";
  }
  if (last?.status === "inProgress") return "working";
  if (last?.status === "failed") return "failed";
  if (last?.status === "completed") return "done";
  return "idle";
}

/** Apply a Codex notification without dropping items that have already streamed. */
export function applyNotification(
  detail: ThreadDetail,
  method: string,
  params: Record<string, unknown>,
): ThreadDetail {
  const next: ThreadDetail = {
    ...detail,
    thread: {
      ...detail.thread,
      turns: detail.thread.turns.map((t) => ({ ...t, items: [...t.items] })),
    },
  };
  if (method === "thread/status/changed") {
    next.thread.status = params.status as typeof next.thread.status;
    return next;
  }
  if (method === "thread/name/updated") {
    next.thread.name = String(params.threadName || params.name || "");
    return next;
  }
  if (method === "turn/started" || method === "turn/completed") {
    next.mode = "managed";
    const turn = params.turn as Turn;
    if (!turn?.id) return detail;
    const existing = next.thread.turns.find((t) => t.id === turn.id);
    if (existing) {
      Object.assign(existing, turn, { items: turn.items?.length ? turn.items : existing.items });
    } else next.thread.turns.push({ ...turn, items: turn.items || [] });
    next.thread.status = { type: method === "turn/started" ? "active" : "idle" };
    if (method === "turn/started") next.permissionUpdate = undefined;
    next.thread.updatedAt = Date.now() / 1000;
    return next;
  }
  const turnId = String(params.turnId || "");
  if (!turnId) return detail;
  let turn = next.thread.turns.find((t) => t.id === turnId);
  if (!turn) {
    turn = { id: turnId, status: "inProgress", items: [] };
    next.thread.turns.push(turn);
  }
  if (method === "item/started" || method === "item/completed") {
    const item = params.item as TranscriptItem;
    if (!item?.id) return detail;
    const index = turn.items.findIndex((i) => i.id === item.id);
    if (index >= 0) turn.items[index] = item;
    else turn.items.push(item);
    return next;
  }
  const itemId = String(params.itemId || "");
  if (!itemId) return detail;
  let item = turn.items.find((i) => i.id === itemId);
  if (!item) {
    item = {
      id: itemId,
      type: method.includes("commandExecution") ? "commandExecution" : "agentMessage",
    };
    turn.items.push(item);
  } else {
    item = { ...item };
    turn.items[turn.items.findIndex((i) => i.id === itemId)] = item;
  }
  if (method === "item/agentMessage/delta" || method === "item/plan/delta") {
    item.text = (item.text || "") + String(params.delta || "");
  } else if (method === "item/commandExecution/outputDelta") {
    item.aggregatedOutput = (item.aggregatedOutput || "") + String(params.delta || "");
  } else if (method === "item/reasoning/summaryTextDelta") {
    item.type = "reasoning";
    const index = Number(params.summaryIndex || 0);
    item.summary = [...(item.summary || [])];
    item.summary[index] = (item.summary[index] || "") + String(params.delta || "");
  } else return detail;
  return next;
}
