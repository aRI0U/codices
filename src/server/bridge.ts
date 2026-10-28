import type {
  BillingSummary,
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
  Turn,
} from "../shared/types.ts";
import type { Config } from "./config.ts";
import { CodexRpc, type RpcMessage } from "./rpc.ts";
import { ProfileStore } from "./store.ts";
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
  #locks = new Set<string>();
  #threadPaths = new Map<string, string>();
  #tokenUsage = new Map<string, ThreadTokenUsage>();
  #rolloutUsage = new RolloutUsageReader();
  #billingCache: { value: BillingSummary; expires: number } | null = null;
  #billingPending: Promise<BillingSummary> | null = null;
  #threadBillingCache = new Map<string, { value: ThreadBilling | null; expires: number }>();
  #threadBillingPending = new Map<string, Promise<ThreadBilling | null>>();

  constructor(public config: Config, rpc = new CodexRpc()) {
    this.rpc = rpc;
    this.store = new ProfileStore(config.dataDir);
    rpc.onMessage = (message) => this.#onMessage(message);
    rpc.onExit = (error) => {
      this.status = { status: "error", error: error.message };
      this.managed.clear();
      this.requests.clear();
      this.#tokenUsage.clear();
      this.#billingCache = null;
      this.#threadBillingCache.clear();
      this.emit({ type: "connection", ...this.status });
    };
  }

  async initialize() {
    await this.store.load();
    await this.connect();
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
      await this.rpc.close();
      const info = await this.rpc.start(this.config.codexBin);
      const [models, account] = await Promise.all([
        this.rpc.call<{ data: Model[] }>("model/list", { limit: 100 }),
        this.rpc.call<{ account: Bootstrap["account"] }>("account/read", { refreshToken: false }),
      ]);
      this.models = models.data;
      this.account = account.account;
      // A new runtime/account must not inherit cached estimates from the prior connection.
      this.#billingCache = null;
      this.#threadBillingCache.clear();
      this.status = { status: "ready", version: info.userAgent };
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
    return {
      connection: this.status,
      models: this.models,
      account: this.account,
      home: this.config.home,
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
    if (message.method === "thread/tokenUsage/updated" && typeof params.threadId === "string") {
      const usage = normalizeTokenUsage(params.tokenUsage);
      if (usage) this.#tokenUsage.set(params.threadId, usage);
    }
    if (message.method === "account/rateLimits/updated") {
      const value = normalizeBilling(params, this.account);
      // A notification lacks ordinaryUsageAllowed; retain only the last explicit answer.
      value.ordinaryUsageAllowed = this.#billingCache?.value.ordinaryUsageAllowed ?? null;
      this.#billingCache = { value, expires: Date.now() + 60000 };
    }
    if (message.method === "thread/started") {
      const thread = params.thread as (Thread & { path?: string | null }) | undefined;
      if (thread?.id && typeof thread.path === "string") {
        this.#threadPaths.set(thread.id, thread.path);
      }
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
      for (const [id, request] of this.requests) {
        if (request.threadId === params.threadId) {
          this.requests.delete(id);
          this.emit({ type: "requestResolved", id });
        }
      }
    }
    this.emit({ type: "notification", method: message.method, params });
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
    const result = await this.rpc.call<{ thread: Thread }>("thread/read", {
      threadId: id,
      includeTurns: true,
    });
    const path = (result.thread as Thread & { path?: string | null }).path;
    if (typeof path === "string") this.#threadPaths.set(id, path);
    return {
      thread: result.thread,
      profile: this.profile(result.thread),
      mode: this.managed.has(id) ? "managed" : "external",
      requests: [...this.requests.values()].filter((r) => r.threadId === id),
    };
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
      return this.#billingCache.value;
    }
    if (this.#billingPending) return await this.#billingPending;
    this.#billingPending = (async () => {
      let value: BillingSummary;
      try {
        const result = await this.rpc.call("account/rateLimits/read", {
          excludeResetCreditDetails: true,
        }, 15000);
        value = normalizeBilling(result, this.account);
      } catch {
        value = normalizeBilling(null, this.account);
      }
      this.#billingCache = { value, expires: Date.now() + 60000 };
      return value;
    })().finally(() => {
      this.#billingPending = null;
    });
    return await this.#billingPending;
  }
  async #readThreadBilling(id: string): Promise<ThreadBilling | null> {
    const cached = this.#threadBillingCache.get(id);
    if (cached && cached.expires > Date.now()) return cached.value;
    const pending = this.#threadBillingPending.get(id);
    if (pending) return await pending;
    const read = (async () => {
      let value: ThreadBilling | null = null;
      try {
        value = normalizeThreadBilling(
          await this.rpc.call("account/usage/read", { threadId: id }, 15000),
          id,
        );
      } catch { /* This optional route is not present or entitled in every runtime. */ }
      this.#threadBillingCache.set(id, { value, expires: Date.now() + 60000 });
      return value;
    })().finally(() => this.#threadBillingPending.delete(id));
    this.#threadBillingPending.set(id, read);
    return await read;
  }
  validateProfile(body: Record<string, unknown>, previous: ChatProfile): ChatProfile {
    let model = body.model === undefined ? previous.model : body.model;
    let effort = body.effort === undefined ? previous.effort : body.effort;
    if (model !== null && (typeof model !== "string" || model.length > 200 || !model.trim())) {
      throw new HttpError(400, "Invalid model");
    }
    if (effort !== null && (typeof effort !== "string" || !EFFORTS.has(effort))) {
      throw new HttpError(400, "Invalid thinking level");
    }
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
    return { model: model as string | null, effort: effort as Effort | null };
  }
  async setProfile(id: string, body: Record<string, unknown>) {
    return await this.#exclusive(id, async () => {
      const detail = await this.read(id);
      const profile = this.validateProfile(body, detail.profile);
      await this.store.set(id, profile);
      return { profile };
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
    const profile = this.validateProfile(body, { model: null, effort: null });
    const sandbox = body.sandbox ?? "workspace-write";
    if (!["workspace-write", "read-only"].includes(String(sandbox))) {
      throw new HttpError(400, "Invalid sandbox");
    }
    const approvalPolicy = body.approvalPolicy ?? "on-request";
    if (!["on-request", "untrusted"].includes(String(approvalPolicy))) {
      throw new HttpError(400, "Invalid approval policy");
    }
    const result = await this.rpc.call<
      { thread: Thread; model: string; reasoningEffort: Effort | null }
    >("thread/start", {
      cwd,
      sandbox,
      approvalPolicy,
      ...(profile.model ? { model: profile.model } : {}),
      ...(profile.effort ? { config: { model_reasoning_effort: profile.effort } } : {}),
    });
    this.managed.add(result.thread.id);
    await this.store.set(result.thread.id, { model: result.model, effort: result.reasoningEffort });
    if (typeof body.title === "string" && body.title.trim()) {
      const name = body.title.trim().slice(0, 160);
      await this.rpc.call("thread/name/set", { threadId: result.thread.id, name });
      result.thread.name = name;
    }
    this.emit({ type: "threadsChanged" });
    return { thread: result.thread };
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
  async #ensureManaged(id: string) {
    if (this.managed.has(id)) return;
    try {
      await this.rpc.call("thread/resume", { threadId: id, excludeTurns: true });
      this.managed.add(id);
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
      const detail = await this.read(id);
      if (
        detail.thread.status?.type === "active" ||
        detail.thread.turns.at(-1)?.status === "inProgress"
      ) {
        throw new HttpError(
          409,
          this.managed.has(id)
            ? "Codex is already working in this chat. Refresh and send again to steer its active turn."
            : "This chat is running in another Codex client. Send your steering message there, or wait for it to finish.",
          this.managed.has(id) ? "active_turn" : "owned_elsewhere",
        );
      }
      const profile = this.validateProfile(body, detail.profile);
      await this.#ensureManaged(id);
      const result = await this.rpc.call<{ turn: Turn }>("turn/start", {
        threadId: id,
        input: [{ type: "text", text: body.text, text_elements: [] }],
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.effort ? { effort: profile.effort } : {}),
      });
      await this.store.set(id, profile);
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
