export type Effort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export type ChatState = "idle" | "working" | "waiting" | "done" | "failed" | "external";
export type ApprovalMode = "ask" | "auto" | "full" | "read-only";
export interface ChatProfile {
  model: string | null;
  effort: Effort | null;
  /** Omitted on older profiles to preserve the thread's existing permission settings. */
  approvalMode?: ApprovalMode;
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
  permissionUpdate?: "next-turn";
}
export interface Bootstrap {
  connection: { status: "connecting" | "ready" | "error"; error?: string; version?: string };
  models: Model[];
  account: {
    type: string;
    email?: string;
    planType?: string;
    workspaceRouting?: {
      chatgptAccountId?: string;
      backendOrigin?: string;
    } | null;
  } | null;
  home: string;
  capabilities?: { approvalModes?: boolean; billingHistory?: boolean };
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

/** Counts reported by Codex. Missing fields stay unknown rather than becoming zero. */
export interface TokenUsageBreakdown {
  totalTokens: number | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
}
export interface ThreadTokenUsage {
  total: TokenUsageBreakdown;
  last: TokenUsageBreakdown;
  modelContextWindow: number | null;
}
export interface ThreadBillingGroup {
  model: string | null;
  reasoningEffort: string | null;
  speed: string | null;
  estimatedUsageCreditsMicros: string | null;
  netNewInputTokens: number | null;
  cachedInputTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}
/** Runtime estimates, not an invoice. Micros are strings so integer precision is preserved. */
export interface ThreadBilling {
  estimatedUsageCreditsMicros: string | null;
  estimatedUsageUsdMicros: string | null;
  groups: ThreadBillingGroup[];
}
export interface ThreadUsageResponse {
  tokenUsage: ThreadTokenUsage | null;
  billing: ThreadBilling | null;
}
export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}
export interface CreditsSnapshot {
  hasCredits: boolean;
  unlimited: boolean;
  balance: string | null;
}
export interface SpendControlLimitSnapshot {
  limit: string;
  used: string;
  remainingPercent: number;
  resetsAt: number;
}
export interface BillingSummary {
  authType: string | null;
  planType: string | null;
  available: boolean;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  credits: CreditsSnapshot | null;
  individualLimit: SpendControlLimitSnapshot | null;
  ordinaryUsageAllowed: boolean | null;
  /** Workspace identity attached to the native usage snapshot, when reported. */
  accountId?: string | null;
  /** Only known native spend-counter units; never infer a credits-to-dollar conversion. */
  spendUnit?: "credits" | "usd" | null;
}

/** Account token buckets retain the calendar dates supplied by the service. */
export interface BillingHistoryDay {
  date: string;
  tokens: number | null;
  /** Recorded changes to the account's spend counter, never a token-price conversion. */
  trackedCreditsMicros: string | null;
}
/** A native thread estimate pair for this account; no fixed credit price is assumed. */
export interface BillingUsdQuote {
  creditsMicros: string;
  usdMicros: string;
  /** Present only when every native billing group reports a safe token total. */
  totalTokens: number | null;
  updatedAt: string;
}
export interface BillingHistory {
  fetchedAt: string;
  timeZone: "UTC";
  account: BillingSummary;
  tokenHistoryAvailable: boolean;
  lifetimeTokens: number | null;
  warnings?: string[];
  usdQuote?: BillingUsdQuote | null;
  days: BillingHistoryDay[];
  tracking: {
    startedAt: string | null;
    lastObservedAt: string | null;
    /** Gaps/resets/corrections whose spending cannot be assigned to a day. */
    gaps: number;
    available: boolean;
  };
}
