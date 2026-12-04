import type {
  ApprovalMode,
  BillingHistory,
  BillingSummary,
  BillingUsdQuote,
  Bootstrap,
  ChatProfile,
  Effort,
  Model,
  PendingRequest,
  ServerEvent,
  Thread,
  ThreadBilling,
  ThreadDetail,
  ThreadSummary,
  ThreadTokenUsage,
  ThreadUsageResponse,
  TranscriptItem,
  Turn,
} from "../shared/types.ts";
import { getItemImages, type TranscriptImage } from "../shared/images.ts";
import { APPROVAL_MODES, approvalPreset } from "../shared/permissions.ts";
import type { Config } from "./config.ts";
import { CodexRpc, RpcError, type RpcMessage } from "./rpc.ts";
import { ProfileStore } from "./store.ts";
import { isHeaderOnlyRollout } from "./history.ts";
import { CreditUsageLedger, normalizeAccountUsage } from "./billing-history.ts";
import {
  normalizeBilling,
  normalizeThreadBilling,
  normalizeTokenUsage,
  RolloutUsageReader,
} from "./usage.ts";

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}
export const EFFORTS = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);

type AccountResponse = {
  account: Bootstrap["account"];
  workspaceRouting?: NonNullable<Bootstrap["account"]>["workspaceRouting"];
};
function accountMetadata(result: AccountResponse): Bootstrap["account"] {
  return result.account
    ? {
      ...result.account,
      ...(result.workspaceRouting ? { workspaceRouting: result.workspaceRouting } : {}),
    }
    : null;
}

function nativeUsdQuote(value: ThreadBilling | null, updatedAt: number): BillingUsdQuote | null {
  const creditsMicros = value?.estimatedUsageCreditsMicros;
  const usdMicros = value?.estimatedUsageUsdMicros;
  if (
    !value || !creditsMicros || !usdMicros || !/^\d+$/.test(creditsMicros) ||
    !/^\d+$/.test(usdMicros) || BigInt(creditsMicros) <= 0n
  ) return null;
  let totalTokens: number | null = value.groups.length ? 0 : null;
  for (const group of value.groups) {
    if (
      totalTokens === null || group.totalTokens === null ||
      !Number.isSafeInteger(group.totalTokens) || group.totalTokens < 0 ||
      !Number.isSafeInteger(totalTokens + group.totalTokens)
    ) {
      totalTokens = null;
      break;
    }
    totalTokens += group.totalTokens;
  }
  return {
    creditsMicros,
    usdMicros,
    totalTokens: totalTokens && totalTokens > 0 ? totalTokens : null,
    updatedAt: new Date(updatedAt).toISOString(),
  };
}

export class Bridge {
  rpc: CodexRpc;
  store: ProfileStore;
  status: Bootstrap["connection"] = { status: "connecting" };
  models: Model[] = [];
  account: Bootstrap["account"] = null;
  requests = new Map<string, PendingRequest>();
  managed = new Set<string>();
  listeners = new Set<(event: ServerEvent) => void>();
  #starting: Promise<void> | null = null;
  #profilesLoaded = false;
  #locks = new Set<string>();
  #threadPaths = new Map<string, string>();
  #tokenUsage = new Map<string, ThreadTokenUsage>();
  #rolloutUsage = new RolloutUsageReader();
  #billingCache: { value: BillingSummary; expires: number } | null = null;
  #billingPending: Promise<BillingSummary> | null = null;
  #creditLedger: CreditUsageLedger;
  #billingHistoryCache: { value: BillingHistory; expires: number } | null = null;
  #billingHistoryPending: Promise<BillingHistory> | null = null;
  #accountUsage: ReturnType<typeof normalizeAccountUsage> | null = null;
  #billingGeneration = 0;
  #usdQuoteCache: { accountId: string; value: BillingUsdQuote | null; expires: number } | null =
    null;
  #usdQuotePending: {
    accountId: string;
    generation: number;
    promise: Promise<BillingUsdQuote | null>;
  } | null = null;
  #threadBillingCache = new Map<string, { value: ThreadBilling | null; expires: number }>();
  #threadBillingPending = new Map<string, Promise<ThreadBilling | null>>();
  #imageItems = new Map<string, { images: TranscriptImage[]; cwd?: string; revision: number }>();
  #imageChars = 0;
  #imageRevision = 0;
  #threadCwds = new Map<string, string>();
  #imageLoads = new Map<string, Promise<ThreadDetail>>();
  #imageText = new Map<string, string>();
  #activeTurns = new Map<string, string>();
  #completedTurns = new Map<string, string>();
  #threadSettingsSupported: boolean | null = null;
  #turnSettingsSupported: boolean | null = null;
  #permissionSettings = new Map<string, Record<string, unknown>>();
  #pendingPermissions = new Map<string, { requiresStart: boolean }>();

  constructor(public config: Config, rpc = new CodexRpc()) {
    this.rpc = rpc;
    this.store = new ProfileStore(config.dataDir);
    this.#creditLedger = new CreditUsageLedger(config.dataDir);
    rpc.onMessage = (message) => this.#onMessage(message);
    rpc.onExit = (error) => {
      this.status = { status: "error", error: error.message };
      this.managed.clear();
      this.#clearPermissionState();
      this.requests.clear();
      this.#tokenUsage.clear();
      this.#billingCache = null;
      this.#billingHistoryCache = null;
      this.#accountUsage = null;
      this.#billingGeneration++;
      this.#clearUsdQuote();
      this.#threadBillingCache.clear();
      this.#clearImages();
      this.emit({ type: "connection", ...this.status });
    };
  }

  initialize() {
    return this.connect();
  }
  connect(): Promise<void> {
    if (this.#starting) return this.#starting;
    if (this.status.status === "ready") return Promise.resolve();
    this.#starting = this.#connect().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }
  async #connect() {
    this.status = { status: "connecting" };
    this.emit({ type: "connection", ...this.status });
    try {
      if (!this.#profilesLoaded) {
        await this.store.load();
        this.#profilesLoaded = true;
      }
      await this.rpc.close();
      const info = await this.rpc.start(this.config.codexBin);
      const [models, account] = await Promise.all([
        this.rpc.call<{ data: Model[] }>("model/list", { limit: 100 }),
        this.rpc.call<AccountResponse>("account/read", { refreshToken: false }),
      ]);
      this.models = models.data;
      this.account = accountMetadata(account);
      // A new runtime/account must not inherit cached estimates from the prior connection.
      this.#billingCache = null;
      this.#billingHistoryCache = null;
      this.#accountUsage = null;
      this.#billingGeneration++;
      this.#clearUsdQuote();
      this.#threadBillingCache.clear();
      this.#clearImages();
      this.status = { status: "ready", version: info.userAgent };
      this.#clearPermissionState();
    } catch (error) {
      this.status = {
        status: "error",
        error: error instanceof Error ? error.message : "Codex failed to start",
      };
      await this.rpc.close();
    }
    this.emit({ type: "connection", ...this.status });
  }
  ready() {
    if (this.status.status !== "ready") {
      throw new HttpError(503, this.status.error ?? "Codex is still connecting", "disconnected");
    }
  }
  bootstrap(): Bootstrap {
    const workspaceId = this.account?.workspaceRouting?.chatgptAccountId;
    return {
      connection: this.status,
      models: this.models,
      account: this.account && {
        type: this.account.type,
        planType: this.account.planType,
        ...(workspaceId ? { workspaceRouting: { chatgptAccountId: workspaceId } } : {}),
      },
      home: this.config.home,
      capabilities: { approvalModes: true, billingHistory: true },
    };
  }
  emit(event: ServerEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
  #onMessage(message: RpcMessage) {
    if (!message.method) return;
    const params = message.params ?? {};
    if (message.id !== undefined) {
      const threadId = typeof params.threadId === "string" ? params.threadId : "";
      const request: PendingRequest = {
        id: crypto.randomUUID(),
        rpcId: message.id,
        method: message.method,
        threadId,
        params,
        createdAt: Date.now(),
      };
      this.requests.set(request.id, request);
      this.emit({ type: "request", request });
      return;
    }
    if (message.method === "account/updated") {
      const generation = ++this.#billingGeneration;
      this.account = null;
      this.#billingCache = null;
      this.#billingHistoryCache = null;
      this.#accountUsage = null;
      this.#clearUsdQuote();
      this.#threadBillingCache.clear();
      this.rpc.call<AccountResponse>("account/read", { refreshToken: false })
        .then((result) => {
          if (this.#billingGeneration !== generation) return;
          this.account = accountMetadata(result);
          this.#billingGeneration++;
          this.#billingCache = null;
          this.#billingHistoryCache = null;
          this.#accountUsage = null;
          this.#clearUsdQuote();
          this.#threadBillingCache.clear();
          this.emit({ type: "notification", method: "account/metadataUpdated", params: {} });
        }).catch(() => {});
    }
    if (message.method === "thread/tokenUsage/updated" && typeof params.threadId === "string") {
      const usage = normalizeTokenUsage(params.tokenUsage);
      if (usage) this.#tokenUsage.set(params.threadId, usage);
    }
    if (message.method === "turn/started" && typeof params.threadId === "string") {
      const turn = params.turn as Turn | undefined;
      if (turn?.id) this.#activeTurns.set(params.threadId, turn.id);
    }
    if (message.method === "thread/settings/updated" && typeof params.threadId === "string") {
      const settings = params.threadSettings as Record<string, unknown> | undefined;
      if (
        settings && settings.approvalPolicy !== undefined &&
        settings.approvalsReviewer !== undefined && settings.sandboxPolicy !== undefined
      ) {
        this.#permissionSettings.set(params.threadId, {
          approvalPolicy: settings.approvalPolicy,
          approvalsReviewer: settings.approvalsReviewer,
          sandboxPolicy: settings.sandboxPolicy,
        });
      }
    }
    if (message.method === "account/rateLimits/updated") {
      const value = normalizeBilling(params, this.account);
      const previous = this.#billingCache?.value;
      const hasCounter = value.individualLimit !== null;
      // Native notifications can be sparse. Retain display metadata, but a quota-only
      // notification cannot postpone the next complete account read or fresh counter sample.
      value.ordinaryUsageAllowed = previous?.ordinaryUsageAllowed ?? null;
      value.accountId ??= previous?.accountId ?? null;
      value.primary ??= previous?.primary ?? null;
      value.secondary ??= previous?.secondary ?? null;
      value.credits ??= previous?.credits ?? null;
      value.individualLimit ??= previous?.individualLimit ?? null;
      this.#billingCache = { value, expires: hasCounter ? Date.now() + 60000 : 0 };
      // Store only observed counter changes. Initial totals and intervals without coverage
      // never become fabricated daily charges. Notification handling remains nonblocking.
      if (hasCounter) this.#creditLedger.observe(this.account, value, new Date()).catch(() => {});
    }
    if (message.method === "thread/started") {
      const thread = params.thread as (Thread & { path?: string | null }) | undefined;
      if (thread?.id && typeof thread.path === "string") {
        this.#threadPaths.set(thread.id, thread.path);
      }
      if (thread?.id && typeof thread.cwd === "string") this.#threadCwds.set(thread.id, thread.cwd);
    }
    if (
      ["item/started", "item/completed"].includes(message.method) &&
      typeof params.threadId === "string"
    ) {
      const item = params.item as TranscriptItem | undefined;
      if (item?.id && typeof item.type === "string") {
        this.#rememberImages(params.threadId, item, undefined, ++this.#imageRevision);
        const key = `${params.threadId}\0${item.id}`;
        if (message.method === "item/started" && item.type === "agentMessage") {
          this.#imageText.set(key, item.text ?? "");
        } else if (message.method === "item/completed") this.#imageText.delete(key);
      }
    }
    if (
      message.method === "item/agentMessage/delta" && typeof params.threadId === "string" &&
      typeof params.itemId === "string" && typeof params.delta === "string"
    ) {
      const key = `${params.threadId}\0${params.itemId}`;
      const text = ((this.#imageText.get(key) ?? "") + params.delta).slice(0, 2 * 1024 * 1024);
      this.#imageText.set(key, text);
      // Ordinary deltas skip Markdown parsing; active buffers disappear at item/turn completion.
      if (text.includes("![")) {
        this.#rememberImages(
          params.threadId,
          {
            id: params.itemId,
            type: "agentMessage",
            text,
          },
          undefined,
          ++this.#imageRevision,
        );
      }
      while (
        this.#imageText.size > 128 ||
        [...this.#imageText.values()].reduce((sum, value) => sum + value.length, 0) >
          8 * 1024 * 1024
      ) this.#imageText.delete(this.#imageText.keys().next().value!);
    }
    if (message.method === "serverRequest/resolved") {
      for (const [id, request] of this.requests) {
        if (request.rpcId === params.requestId) {
          this.requests.delete(id);
          this.emit({ type: "requestResolved", id });
        }
      }
    }
    if (message.method === "turn/completed") {
      const turn = params.turn as Turn | undefined;
      if (typeof params.threadId === "string" && turn?.id) {
        this.#completedTurns.set(params.threadId, turn.id);
        if (this.#activeTurns.get(params.threadId) === turn.id) {
          this.#activeTurns.delete(params.threadId);
        }
        if (this.#pendingPermissions.get(params.threadId)?.requiresStart === false) {
          this.#pendingPermissions.delete(params.threadId);
        }
      }
      for (const key of this.#imageText.keys()) {
        if (key.startsWith(`${params.threadId}\0`)) this.#imageText.delete(key);
      }
      for (const [id, request] of this.requests) {
        if (request.threadId === params.threadId) {
          this.requests.delete(id);
          this.emit({ type: "requestResolved", id });
        }
      }
    }
    this.emit({
      type: "notification",
      method: message.method,
      params: message.method === "account/updated" ? {} : params,
    });
  }

  async list(search: URLSearchParams) {
    this.ready();
    return await this.rpc.call<{ data: ThreadSummary[]; nextCursor: string | null }>(
      "thread/list",
      {
        limit: 60,
        sortKey: "updated_at",
        sortDirection: "desc",
        modelProviders: [],
        sourceKinds: search.get("subagents") === "true"
          ? [
            "subAgent",
            "subAgentReview",
            "subAgentCompact",
            "subAgentThreadSpawn",
            "subAgentOther",
          ]
          : ["cli", "vscode", "exec", "appServer", "unknown"],
        useStateDbOnly: true,
        archived: search.get("archived") === "true",
        ...(search.get("cursor") ? { cursor: search.get("cursor") } : {}),
        ...(search.get("search") ? { searchTerm: search.get("search")!.slice(0, 500) } : {}),
      },
    );
  }
  profile(thread: Thread): ChatProfile {
    const raw = thread as Thread & { model?: string; reasoningEffort?: Effort };
    return this.store.get(thread.id) ??
      { model: raw.model ?? null, effort: raw.reasoningEffort ?? null };
  }
  async read(id: string): Promise<ThreadDetail> {
    this.ready();
    const imageRevision = this.#imageRevision;
    let result: { thread: Thread };
    try {
      result = await this.rpc.call<{ thread: Thread }>("thread/read", {
        threadId: id,
        includeTurns: true,
      });
    } catch (error) {
      if (!(error instanceof RpcError) || error.message !== "list_turns is not supported yet") {
        throw error;
      }
      const metadata = await this.rpc.call<{ thread: Thread & { path?: string | null } }>(
        "thread/read",
        { threadId: id, includeTurns: false },
      );
      const thread = metadata.thread;
      if (
        !thread || thread.id !== id || thread.preview !== "" ||
        !["idle", "notLoaded"].includes(thread.status?.type) ||
        !await isHeaderOnlyRollout(thread.path, id)
      ) throw error;
      // Some runtimes cannot list a paginated store until its first turn. A matching
      // header-only rollout proves this is empty, including after a server restart.
      result = { thread: { ...thread, turns: [] } };
    }
    const path = (result.thread as Thread & { path?: string | null }).path;
    if (typeof path === "string") this.#threadPaths.set(id, path);
    this.#threadCwds.set(id, result.thread.cwd);
    for (const turn of result.thread.turns) {
      for (const item of turn.items) {
        this.#rememberImages(id, item, result.thread.cwd, imageRevision);
      }
    }
    const profile = this.profile(result.thread);
    const externalActive = !this.managed.has(id) && profile.approvalMode !== undefined &&
      (result.thread.status?.type === "active" ||
        result.thread.turns.at(-1)?.status === "inProgress");
    return {
      thread: result.thread,
      profile,
      mode: this.managed.has(id) ? "managed" : "external",
      requests: [...this.requests.values()].filter((r) => r.threadId === id),
      ...(this.#pendingPermissions.has(id) || externalActive
        ? { permissionUpdate: "next-turn" as const }
        : {}),
    };
  }
  #clearImages() {
    this.#imageItems.clear();
    this.#imageChars = 0;
    this.#threadCwds.clear();
    this.#imageLoads.clear();
    this.#imageText.clear();
  }
  #rememberImages(id: string, item: TranscriptItem, cwd?: string, revision = this.#imageRevision) {
    const key = `${id}\0${item.id}`;
    const previous = this.#imageItems.get(key);
    if (previous && previous.revision > revision) return;
    if (previous) {
      this.#imageChars -= previous.images.reduce((sum, image) => sum + image.source.length, 0);
      this.#imageItems.delete(key);
    }
    const images = getItemImages(item);
    if (!images.length) return;
    this.#imageItems.set(key, {
      images,
      cwd: cwd ?? this.#threadCwds.get(id),
      revision,
    });
    this.#imageChars += images.reduce((sum, image) => sum + image.source.length, 0);
    // Cache image references only, with a budget for embedded data; never retain whole transcripts.
    while (this.#imageItems.size > 512 || this.#imageChars > 64 * 1024 * 1024) {
      const oldestKey = this.#imageItems.keys().next().value!;
      const oldest = this.#imageItems.get(oldestKey)!;
      this.#imageItems.delete(oldestKey);
      this.#imageChars -= oldest.images.reduce((sum, image) => sum + image.source.length, 0);
    }
  }
  /** Address an actual transcript image by item/index, never a client-supplied filesystem path. */
  async imageSource(id: string, itemId: string, index: number) {
    this.ready();
    if (
      !itemId || itemId.length > 300 || /[\0\r\n]/.test(itemId) || !Number.isInteger(index) ||
      index < 0 || index >= 128
    ) {
      throw new HttpError(400, "Choose an image from this conversation.");
    }
    const key = `${id}\0${itemId}`;
    let cached = this.#imageItems.get(key);
    if (!cached) {
      let pending = this.#imageLoads.get(id);
      if (!pending) {
        pending = this.read(id).finally(() => this.#imageLoads.delete(id));
        this.#imageLoads.set(id, pending);
      }
      const detail = await pending;
      cached = this.#imageItems.get(key);
      if (!cached) {
        const item = detail.thread.turns.flatMap((turn) => turn.items).find((entry) =>
          entry.id === itemId
        );
        if (!item) throw new HttpError(404, "This image is not part of this conversation.");
        this.#rememberImages(id, item, detail.thread.cwd);
        cached = this.#imageItems.get(key);
      }
    }
    const image = cached?.images[index];
    if (!image) throw new HttpError(404, "This image is not part of this conversation.");
    if (!cached!.cwd) cached!.cwd = this.#threadCwds.get(id);
    if (!cached!.cwd) {
      const { thread } = await this.rpc.call<{ thread: { cwd: string } }>("thread/read", {
        threadId: id,
        includeTurns: false,
      });
      this.#threadCwds.set(id, thread.cwd);
      cached!.cwd = thread.cwd;
    }
    // Promote to the end of the bounded cache while the image is being viewed.
    this.#imageItems.delete(key);
    this.#imageItems.set(key, cached!);
    return { ...image, cwd: cached!.cwd! };
  }
  /** Token counts are local/live; billing reads share a one-minute cache and never run inference. */
  async usage(id: string): Promise<ThreadUsageResponse> {
    this.ready();
    let tokenUsage = this.managed.has(id) ? this.#tokenUsage.get(id) ?? null : null;
    if (!tokenUsage) {
      let path = this.#threadPaths.get(id);
      if (!path) {
        const result = await this.rpc.call<{ thread: Thread & { path?: string | null } }>(
          "thread/read",
          {
            threadId: id,
            includeTurns: false,
          },
        );
        if (typeof result.thread.path === "string") {
          path = result.thread.path;
          this.#threadPaths.set(id, path);
        }
      }
      tokenUsage = await this.#rolloutUsage.read(path);
    }
    const billing = await this.#readThreadBilling(id);
    return { tokenUsage, billing };
  }
  async billing(): Promise<BillingSummary> {
    this.ready();
    if (this.#billingCache && this.#billingCache.expires > Date.now()) {
      const routedId = this.account?.workspaceRouting?.chatgptAccountId;
      if (
        routedId && this.#billingCache.value.accountId &&
        routedId !== this.#billingCache.value.accountId
      ) {
        throw new HttpError(409, "The workspace changed. Reconnect Codices to refresh billing.");
      }
      return this.#billingCache.value;
    }
    if (this.#billingPending) return await this.#billingPending;
    const generation = this.#billingGeneration;
    const account = this.account;
    this.#billingPending = (async () => {
      let value: BillingSummary;
      try {
        const result = await this.rpc.call("account/rateLimits/read", {
          excludeResetCreditDetails: true,
        }, 15000);
        value = normalizeBilling(result, account);
      } catch {
        value = normalizeBilling(null, account);
      }
      if (generation !== this.#billingGeneration) {
        throw new HttpError(409, "The account changed. Refresh billing to load its usage.");
      }
      const routedId = account?.workspaceRouting?.chatgptAccountId;
      if (routedId && value.accountId && routedId !== value.accountId) {
        throw new HttpError(409, "The workspace changed. Reconnect Codices to refresh billing.");
      }
      await this.#creditLedger.observe(account, value, new Date());
      if (generation !== this.#billingGeneration) {
        throw new HttpError(409, "The account changed. Refresh billing to load its usage.");
      }
      this.#billingCache = { value, expires: Date.now() + 60000 };
      return value;
    })().finally(() => {
      this.#billingPending = null;
    });
    return await this.#billingPending;
  }
  /** Native dated activity plus locally recorded spend-counter changes; no model requests. */
  async billingHistory(): Promise<BillingHistory> {
    this.ready();
    if (this.#billingHistoryCache && this.#billingHistoryCache.expires > Date.now()) {
      return this.#billingHistoryCache.value;
    }
    if (this.#billingHistoryPending) return await this.#billingHistoryPending;
    const generation = this.#billingGeneration;
    const identity = this.account;
    this.#billingHistoryPending = (async () => {
      const warnings: string[] = [];
      const [account, activity] = await Promise.all([
        this.billing(),
        this.rpc.call("account/usage/read", {}, 15000).then(normalizeAccountUsage).catch(() => {
          warnings.push(
            this.#accountUsage?.tokenHistoryAvailable
              ? "Token history could not be refreshed. Showing the last available token counts."
              : "Daily token history is not available from this Codex connection.",
          );
          return this.#accountUsage ?? normalizeAccountUsage(null);
        }),
      ]);
      if (generation !== this.#billingGeneration) {
        throw new HttpError(409, "The account changed. Refresh billing to load its usage.");
      }
      this.#accountUsage = activity;
      const [recorded, usdQuote] = await Promise.all([
        this.#creditLedger.snapshot(identity, account),
        this.#readUsdQuote(account),
      ]);
      if (generation !== this.#billingGeneration) {
        throw new HttpError(409, "The account changed. Refresh billing to load its usage.");
      }
      const dates = new Map(activity.days.map((day) => [day.date, { ...day }]));
      for (const day of recorded.days) {
        dates.set(day.date, {
          date: day.date,
          tokens: dates.get(day.date)?.tokens ?? null,
          trackedCreditsMicros: day.trackedCreditsMicros,
        });
      }
      const value: BillingHistory = {
        fetchedAt: new Date().toISOString(),
        timeZone: "UTC",
        account,
        tokenHistoryAvailable: activity.tokenHistoryAvailable,
        lifetimeTokens: activity.lifetimeTokens,
        days: [...dates.values()].sort((a, b) => a.date.localeCompare(b.date)),
        tracking: recorded.tracking,
        usdQuote,
        ...(warnings.length ? { warnings } : {}),
      };
      this.#billingHistoryCache = { value, expires: Date.now() + 60000 };
      return value;
    })().finally(() => {
      this.#billingHistoryPending = null;
    });
    return await this.#billingHistoryPending;
  }
  #clearUsdQuote() {
    this.#usdQuoteCache = null;
    this.#usdQuotePending = null;
    this.#threadBillingPending.clear();
  }
  /** A bounded, optional metadata lookup; only requested when the billing panel needs history. */
  async #readUsdQuote(account: BillingSummary): Promise<BillingUsdQuote | null> {
    const accountId = account.accountId;
    if (!accountId || !/chatgpt/i.test(account.authType ?? "")) return null;
    const generation = this.#billingGeneration;
    const cached = this.#usdQuoteCache;
    if (cached?.accountId === accountId && cached.expires > Date.now()) return cached.value;
    const pending = this.#usdQuotePending;
    if (pending?.accountId === accountId && pending.generation === generation) {
      return await pending.promise;
    }
    const read = (async () => {
      let value: BillingUsdQuote | null = null;
      try {
        const now = Date.now();
        for (
          const entry of [...this.#threadBillingCache.values()].sort((a, b) =>
            b.expires - a.expires
          )
        ) {
          if (entry.expires <= now) continue;
          value = nativeUsdQuote(entry.value, entry.expires - 60000);
          if (value) break;
        }
        if (!value) {
          const result = await this.rpc.call<{ data: { id: string }[] }>("thread/list", {
            limit: 3,
            sortKey: "updated_at",
            sortDirection: "desc",
            modelProviders: [],
            sourceKinds: ["cli", "vscode", "exec", "appServer", "unknown"],
            useStateDbOnly: true,
            archived: false,
          }, 15000);
          for (const thread of Array.isArray(result?.data) ? result.data.slice(0, 3) : []) {
            if (generation !== this.#billingGeneration) return null;
            if (typeof thread?.id !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(thread.id)) {
              continue;
            }
            const billing = await this.#readThreadBilling(thread.id);
            if (generation !== this.#billingGeneration) return null;
            value = nativeUsdQuote(billing, Date.now());
            if (value) break;
          }
        }
      } catch { /* Optional native dollar estimates must not hide token or credit history. */ }
      if (generation !== this.#billingGeneration) return null;
      this.#usdQuoteCache = { accountId, value, expires: Date.now() + 5 * 60000 };
      return value;
    })().finally(() => {
      if (this.#usdQuotePending?.promise === read) this.#usdQuotePending = null;
    });
    this.#usdQuotePending = { accountId, generation, promise: read };
    return await read;
  }
  async #readThreadBilling(id: string): Promise<ThreadBilling | null> {
    const cached = this.#threadBillingCache.get(id);
    if (cached && cached.expires > Date.now()) return cached.value;
    const pending = this.#threadBillingPending.get(id);
    if (pending) return await pending;
    const generation = this.#billingGeneration;
    const read = (async () => {
      let value: ThreadBilling | null = null;
      try {
        value = normalizeThreadBilling(
          await this.rpc.call("account/usage/read", { threadId: id }, 15000),
          id,
        );
      } catch { /* This optional route is not present or entitled in every runtime. */ }
      if (generation !== this.#billingGeneration) return null;
      this.#threadBillingCache.set(id, { value, expires: Date.now() + 60000 });
      return value;
    })().finally(() => {
      if (this.#threadBillingPending.get(id) === read) this.#threadBillingPending.delete(id);
    });
    this.#threadBillingPending.set(id, read);
    return await read;
  }
  #clearPermissionState() {
    this.#activeTurns.clear();
    this.#completedTurns.clear();
    this.#permissionSettings.clear();
    this.#pendingPermissions.clear();
    this.#threadSettingsSupported = null;
    this.#turnSettingsSupported = null;
  }
  #permissionFields(mode: ApprovalMode, cwd: string) {
    const { approvalPolicy, approvalsReviewer, sandboxPolicy } = approvalPreset(mode, cwd);
    return { approvalPolicy, approvalsReviewer, sandboxPolicy };
  }
  async #applyApprovalMode(
    thread: Thread,
    previous: ApprovalMode | undefined,
    mode: ApprovalMode,
  ): Promise<"applied" | "next-turn"> {
    if (!this.managed.has(thread.id) || this.#threadSettingsSupported === false) return "next-turn";
    const fields = this.#permissionFields(mode, thread.cwd);
    const previousSettings = this.#permissionSettings.get(thread.id) ??
      (previous ? this.#permissionFields(previous, thread.cwd) : undefined);
    try {
      await this.rpc.call("thread/settings/update", { threadId: thread.id, ...fields });
      this.#threadSettingsSupported = true;
      this.#permissionSettings.set(thread.id, fields);
    } catch (error) {
      if (!unsupportedSettingsMethod(error, "thread/settings/update")) throw error;
      this.#threadSettingsSupported = false;
      return "next-turn";
    }
    if (thread.status?.type !== "active") return "applied";
    const turnId = this.#activeTurns.get(thread.id);
    if (!turnId || this.#turnSettingsSupported === false) return "next-turn";
    try {
      const result = await this.rpc.call<{ status: string }>("turn/settings/update", {
        threadId: thread.id,
        turnId,
        approvalsReviewer: fields.approvalsReviewer,
      });
      this.#turnSettingsSupported = true;
      // Active turns retain their sandbox. Only reviewer changes between the two
      // workspace modes can be reported as fully applied to the current turn.
      return result.status === "applied" && ["ask", "auto"].includes(mode) &&
          previous !== undefined && ["ask", "auto"].includes(previous)
        ? "applied"
        : "next-turn";
    } catch (error) {
      if (unsupportedSettingsMethod(error, "turn/settings/update")) {
        this.#turnSettingsSupported = false;
        return "next-turn";
      }
      // Keep the saved profile and future runtime settings aligned if an active
      // turn rejects the reviewer change after the thread update succeeded.
      if (!previousSettings) return "next-turn";
      await this.rpc.call("thread/settings/update", { threadId: thread.id, ...previousSettings });
      this.#permissionSettings.set(thread.id, previousSettings);
      throw error;
    }
  }
  validateProfile(body: Record<string, unknown>, previous: ChatProfile): ChatProfile {
    let model = body.model === undefined ? previous.model : body.model;
    let effort = body.effort === undefined ? previous.effort : body.effort;
    const approvalMode = body.approvalMode === undefined
      ? previous.approvalMode
      : body.approvalMode;
    if (model !== null && (typeof model !== "string" || model.length > 200 || !model.trim())) {
      throw new HttpError(400, "Invalid model");
    }
    if (effort !== null && (typeof effort !== "string" || !EFFORTS.has(effort))) {
      throw new HttpError(400, "Invalid thinking level");
    }
    if (
      approvalMode !== undefined &&
      (typeof approvalMode !== "string" || !APPROVAL_MODES.has(approvalMode as ApprovalMode))
    ) throw new HttpError(400, "Invalid approval mode");
    // Resolve defaults now, then persist the concrete choice for this chat.
    model ??= (this.models.find((m) => m.isDefault) ?? this.models[0])?.model ?? null;
    const catalog = this.models.find((m) => m.model === model);
    effort ??= catalog?.defaultReasoningEffort ?? null;
    if (
      catalog && effort &&
      !catalog.supportedReasoningEfforts.some((e) => e.reasoningEffort === effort)
    ) {
      throw new HttpError(400, `${catalog.displayName} does not support ${effort} thinking`);
    }
    return {
      model: model as string | null,
      effort: effort as Effort | null,
      ...(approvalMode === undefined ? {} : { approvalMode: approvalMode as ApprovalMode }),
    };
  }
  async setProfile(id: string, body: Record<string, unknown>) {
    this.ready();
    return await this.#exclusive(id, async () => {
      // Settings need existence and model metadata, not the thread store's history APIs.
      const { thread } = await this.rpc.call<{ thread: Thread }>("thread/read", {
        threadId: id,
        includeTurns: false,
      });
      const stored = this.store.get(id);
      const previous = this.profile(thread);
      const profile = this.validateProfile(body, previous);
      let permissionUpdate: "applied" | "next-turn" | undefined;
      await this.store.set(id, profile);
      if (profile.approvalMode !== previous.approvalMode && profile.approvalMode) {
        try {
          permissionUpdate = await this.#applyApprovalMode(
            thread,
            previous.approvalMode,
            profile.approvalMode,
          );
        } catch (error) {
          await this.store.set(id, stored);
          throw error;
        }
      }
      if (permissionUpdate === "next-turn") {
        this.#pendingPermissions.set(id, {
          requiresStart: !this.managed.has(id) || this.#threadSettingsSupported !== true,
        });
      } else if (permissionUpdate === "applied") this.#pendingPermissions.delete(id);
      else if (this.#pendingPermissions.has(id)) permissionUpdate = "next-turn";
      return { profile, ...(permissionUpdate ? { permissionUpdate } : {}) };
    });
  }
  async create(body: Record<string, unknown>) {
    this.ready();
    const cwd = body.cwd;
    if (typeof cwd !== "string" || !cwd.startsWith("/")) {
      throw new HttpError(400, "Choose an absolute folder path");
    }
    try {
      if (!(await Deno.stat(cwd)).isDirectory) throw new Error();
    } catch {
      throw new HttpError(400, "The selected folder does not exist or is not accessible");
    }
    const legacyCustom = body.approvalMode === undefined && body.approvalPolicy === "untrusted";
    const defaultMode = body.sandbox === "read-only" ? "read-only" : "auto";
    const profile = this.validateProfile(body, {
      model: null,
      effort: null,
      ...(legacyCustom ? {} : { approvalMode: defaultMode }),
    });
    const sandbox = body.sandbox ?? "workspace-write";
    if (
      !["workspace-write", "read-only"].includes(String(sandbox)) &&
      !(profile.approvalMode === "full" && sandbox === "danger-full-access")
    ) {
      throw new HttpError(400, "Invalid sandbox");
    }
    const approvalPolicy = body.approvalPolicy ?? "on-request";
    if (
      !["on-request", "untrusted"].includes(String(approvalPolicy)) &&
      !(profile.approvalMode === "full" && approvalPolicy === "never")
    ) {
      throw new HttpError(400, "Invalid approval policy");
    }
    const preset = profile.approvalMode ? approvalPreset(profile.approvalMode, cwd) : null;
    const result = await this.rpc.call<
      { thread: Thread; model: string; reasoningEffort: Effort | null }
    >("thread/start", {
      cwd,
      sandbox: preset?.sandbox ?? sandbox,
      approvalPolicy: preset?.approvalPolicy ?? approvalPolicy,
      ...(preset ? { approvalsReviewer: preset.approvalsReviewer } : { approvalsReviewer: "user" }),
      ...(profile.model ? { model: profile.model } : {}),
      ...(profile.effort ? { config: { model_reasoning_effort: profile.effort } } : {}),
    });
    this.managed.add(result.thread.id);
    this.#permissionSettings.set(
      result.thread.id,
      preset ? this.#permissionFields(profile.approvalMode!, cwd) : {
        approvalPolicy,
        approvalsReviewer: "user",
        sandboxPolicy:
          approvalPreset(sandbox === "read-only" ? "read-only" : "ask", cwd).sandboxPolicy,
      },
    );
    const selected = {
      model: profile.model ?? result.model,
      effort: profile.effort ?? result.reasoningEffort,
      ...(profile.approvalMode ? { approvalMode: profile.approvalMode } : {}),
    };
    await this.store.set(result.thread.id, selected);
    if (typeof body.title === "string" && body.title.trim()) {
      const name = body.title.trim().slice(0, 160);
      await this.rpc.call("thread/name/set", { threadId: result.thread.id, name });
      result.thread.name = name;
    }
    this.emit({ type: "threadsChanged" });
    return { thread: result.thread, profile: selected };
  }
  async #exclusive<T>(id: string, action: () => Promise<T>): Promise<T> {
    if (this.#locks.has(id)) {
      throw new HttpError(409, "This chat already has a request in progress. Please wait.", "busy");
    }
    this.#locks.add(id);
    try {
      return await action();
    } finally {
      this.#locks.delete(id);
    }
  }
  async #ensureManaged(id: string, profile: ChatProfile, cwd: string) {
    if (this.managed.has(id)) return;
    try {
      const preset = profile.approvalMode ? approvalPreset(profile.approvalMode, cwd) : null;
      await this.rpc.call("thread/resume", {
        threadId: id,
        excludeTurns: true,
        ...(preset
          ? {
            sandbox: preset.sandbox,
            approvalPolicy: preset.approvalPolicy,
            approvalsReviewer: preset.approvalsReviewer,
          }
          : {}),
      });
      this.managed.add(id);
      if (preset) {
        this.#permissionSettings.set(id, this.#permissionFields(profile.approvalMode!, cwd));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        /lock|writer|busy|already.*(running|active|owned)|another.*(process|client)/i.test(message)
      ) {
        throw new HttpError(
          409,
          "This chat is running in another Codex client. Finish or stop it there, then send again. Its saved history remains available here.",
          "owned_elsewhere",
        );
      }
      throw error;
    }
  }
  async turn(id: string, body: Record<string, unknown>) {
    this.ready();
    if (typeof body.text !== "string" || !body.text.trim()) {
      throw new HttpError(400, "Write a message first");
    }
    if (body.text.length > 200000) throw new HttpError(400, "Message is too long");
    return await this.#exclusive(id, async () => {
      const { thread } = await this.rpc.call<{ thread: Thread }>("thread/read", {
        threadId: id,
        includeTurns: false,
      });
      if (thread.status?.type === "active") {
        throw new HttpError(
          409,
          this.managed.has(id)
            ? "Codex is already working in this chat. Refresh and send again to steer its active turn."
            : "This chat is running in another Codex client. Send your steering message there, or wait for it to finish.",
          this.managed.has(id) ? "active_turn" : "owned_elsewhere",
        );
      }
      // Older clients echo their last profile. Change approval modes only through settings.
      const profile = this.validateProfile(
        { model: body.model, effort: body.effort },
        this.profile(thread),
      );
      await this.store.set(id, profile);
      await this.#ensureManaged(id, profile, thread.cwd);
      const preset = profile.approvalMode ? approvalPreset(profile.approvalMode, thread.cwd) : null;
      const result = await this.rpc.call<{ turn: Turn }>("turn/start", {
        threadId: id,
        input: [{ type: "text", text: body.text, text_elements: [] }],
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.effort ? { effort: profile.effort } : {}),
        ...(preset
          ? {
            approvalPolicy: preset.approvalPolicy,
            approvalsReviewer: preset.approvalsReviewer,
            sandboxPolicy: preset.sandboxPolicy,
          }
          : {}),
      });
      if (result.turn.status === "inProgress" && this.#completedTurns.get(id) !== result.turn.id) {
        this.#activeTurns.set(id, result.turn.id);
      }
      this.#pendingPermissions.delete(id);
      this.emit({ type: "threadsChanged" });
      return result;
    });
  }
  async steer(id: string, body: Record<string, unknown>) {
    this.ready();
    if (typeof body.text !== "string" || !body.text.trim()) {
      throw new HttpError(400, "Write a message first");
    }
    if (body.text.length > 200000) throw new HttpError(400, "Message is too long");
    if (
      typeof body.turnId !== "string" || !body.turnId.trim() || body.turnId.length > 200
    ) {
      throw new HttpError(400, "Missing active turn");
    }
    return await this.#exclusive(id, async () => {
      if (!this.managed.has(id)) {
        throw new HttpError(
          409,
          "This chat is running in another Codex client. Send your steering message there, or wait for it to finish.",
          "owned_elsewhere",
        );
      }
      const detail = await this.read(id);
      const activeTurn = detail.thread.turns.at(-1);
      if (activeTurn?.id !== body.turnId || activeTurn?.status !== "inProgress") {
        throw new HttpError(
          409,
          "The active turn changed or finished. Your message was not sent; send again to continue the chat.",
          "stale_turn",
        );
      }
      try {
        return await this.rpc.call<{ turnId: string }>("turn/steer", {
          threadId: id,
          expectedTurnId: body.turnId,
          input: [{ type: "text", text: body.text, text_elements: [] }],
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A turn can finish between the history read and the steering request.
        if (
          /no active turn|expected.*turn|turn.*mismatch|turn.*not active|turn.*completed/i.test(
            message,
          )
        ) {
          throw new HttpError(
            409,
            "The active turn changed or finished. Your message was not sent; send again to continue the chat.",
            "stale_turn",
          );
        }
        throw error;
      }
    });
  }
  async interrupt(id: string, body: Record<string, unknown>) {
    this.ready();
    if (!this.managed.has(id)) throw new HttpError(409, "This chat is not running in Codices");
    if (typeof body.turnId !== "string" || !body.turnId) {
      throw new HttpError(400, "Missing active turn");
    }
    return await this.rpc.call("turn/interrupt", { threadId: id, turnId: body.turnId });
  }
  async rename(id: string, body: Record<string, unknown>) {
    this.ready();
    if (typeof body.name !== "string" || !body.name.trim()) {
      throw new HttpError(400, "Enter a chat name");
    }
    const result = await this.rpc.call("thread/name/set", {
      threadId: id,
      name: body.name.trim().slice(0, 160),
    });
    this.emit({ type: "threadsChanged" });
    return result;
  }
  async archive(id: string) {
    this.ready();
    const result = await this.rpc.call("thread/archive", { threadId: id });
    this.managed.delete(id);
    this.#activeTurns.delete(id);
    this.#completedTurns.delete(id);
    this.#permissionSettings.delete(id);
    this.#pendingPermissions.delete(id);
    this.emit({ type: "threadsChanged" });
    return result;
  }
  async answer(id: string, body: Record<string, unknown>) {
    this.ready();
    const request = this.requests.get(id);
    if (!request) throw new HttpError(404, "This request has already been resolved");
    const response = buildRequestResponse(request, body);
    await this.rpc.send({ id: request.rpcId, result: response });
    this.requests.delete(id);
    this.emit({ type: "requestResolved", id });
    return {};
  }
}

function unsupportedSettingsMethod(error: unknown, method: string): boolean {
  if (!(error instanceof RpcError)) return false;
  if (error.code === -32601) return true;
  return /^(?:unknown|unsupported) method(?:\s|:|$)|^method .+ not found$/i.test(error.message) ||
    ["`", "'", '"'].some((quote) =>
      error.message.startsWith(`unknown variant ${quote}${method}${quote}`)
    );
}

/** Only recognized request formats can grant access; unknown formats remain safely cancellable. */
export function buildRequestResponse(
  request: PendingRequest,
  body: Record<string, unknown>,
): unknown {
  const decision = body.decision;
  if (
    request.method === "item/tool/requestUserInput" || request.method === "tool/requestUserInput"
  ) {
    const questions = request.params.questions;
    if (!Array.isArray(questions)) throw new HttpError(400, "Invalid question request");
    const answers = body.answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
      throw new HttpError(400, "Answer the questions to continue");
    }
    const validated: Record<string, { answers: string[] }> = {};
    for (const question of questions) {
      const value = (answers as Record<string, unknown>)[question.id];
      if (
        !value || typeof value !== "object" ||
        !Array.isArray((value as { answers?: unknown }).answers)
      ) throw new HttpError(400, "Answer each question");
      const list = (value as { answers: unknown[] }).answers;
      if (
        !list.length || list.some((v) => typeof v !== "string" || !v.trim() || v.length > 10000)
      ) throw new HttpError(400, "Enter a valid answer");
      validated[question.id] = { answers: list as string[] };
    }
    return { answers: validated };
  }
  if (!["accept", "decline", "cancel"].includes(String(decision))) {
    throw new HttpError(400, "Invalid approval decision");
  }
  if (
    ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(
      request.method,
    )
  ) return { decision };
  if (request.method === "item/permissions/requestApproval") {
    const permissions = request.params.permissions;
    if (decision === "accept" && (!permissions || typeof permissions !== "object")) {
      throw new HttpError(400, "Invalid permission request");
    }
    return { permissions: decision === "accept" ? permissions : {}, scope: "turn" };
  }
  if (request.method === "mcpServer/elicitation/request") {
    if (decision === "accept" && request.params.mode !== "url") {
      throw new HttpError(
        400,
        "This integration requires a form. Respond in its original client, or decline this request.",
      );
    }
    return { action: decision, content: null, _meta: null };
  }
  throw new HttpError(
    400,
    `Unsupported request: ${request.method}. Stop the turn to cancel it safely.`,
  );
}
