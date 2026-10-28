export type Effort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export type ChatState = "idle" | "working" | "waiting" | "done" | "failed" | "external";
export interface ChatProfile {
  model: string | null;
  effort: Effort | null;
}
export interface Model {
  id: string;
  model: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: Effort;
  supportedReasoningEfforts: { reasoningEffort: Effort; description: string }[];
}
export interface TranscriptItem {
  id: string;
  type: string;
  text?: string;
  content?: { type: string; text?: string; [key: string]: unknown }[];
  command?: string;
  aggregatedOutput?: string;
  status?: string;
  exitCode?: number | null;
  changes?: { path: string; kind: unknown; diff: string }[];
  summary?: string[];
  [key: string]: unknown;
}
export interface Turn {
  id: string;
  status: string;
  items: TranscriptItem[];
  error?: { message: string; [key: string]: unknown } | null;
}
export interface ThreadSummary {
  id: string;
  name?: string | null;
  preview: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  status: { type: string; activeFlags?: string[] };
  source?: unknown;
  gitInfo?: { branch?: string | null; sha?: string | null; originUrl?: string | null } | null;
  modelProvider?: string;
  ephemeral?: boolean;
}
export interface Thread extends ThreadSummary {
  turns: Turn[];
}
export interface PendingRequest {
  id: string;
  rpcId: string | number;
  method: string;
  threadId: string;
  params: Record<string, unknown>;
  createdAt: number;
}
export interface ThreadDetail {
  thread: Thread;
  profile: ChatProfile;
  mode: "managed" | "external";
  requests: PendingRequest[];
}
export interface Bootstrap {
  connection: { status: "connecting" | "ready" | "error"; error?: string; version?: string };
  models: Model[];
  account: { type: string; email?: string; planType?: string } | null;
  home: string;
}
export interface FolderListing {
  path: string;
  parent: string | null;
  directories: { name: string; path: string; git: boolean }[];
  git: { root: string; branch: string } | null;
}
export type ServerEvent =
  | { type: "notification"; method: string; params: Record<string, unknown> }
  | { type: "request"; request: PendingRequest }
  | { type: "requestResolved"; id: string }
  | { type: "connection"; status: string; error?: string }
  | { type: "threadsChanged" };
