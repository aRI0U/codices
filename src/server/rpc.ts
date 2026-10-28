export interface RpcMessage {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
export class RpcError extends Error {
  constructor(message: string, public code = -32000, public data?: unknown) {
    super(message);
  }
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** One serialized JSONL transport. The installed Codex process owns authentication and execution. */
export class CodexRpc {
  #child: Deno.ChildProcess | null = null;
  #writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  #nextId = 0;
  #pending = new Map<number, Pending>();
  #writeChain: Promise<void> = Promise.resolve();
  #closing = false;
  onMessage: (message: RpcMessage) => void = () => {};
  onExit: (error: Error) => void = () => {};

  get connected() {
    return this.#child !== null && !this.#closing;
  }

  async start(binary: string) {
    this.#closing = false;
    const child = new Deno.Command(binary, {
      args: ["app-server", "--listen", "stdio://"],
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
      env: { RUST_LOG: "error" },
    }).spawn();
    this.#child = child;
    this.#writer = child.stdin.getWriter();
    this.#read(child.stdout).catch((e) => this.#failed(e));
    // Drain stderr without retaining transcripts, paths, tokens, or other runtime context in logs.
    child.stderr.pipeTo(new WritableStream({ write() {} })).catch(() => {});
    child.status.then((status) => {
      if (!this.#closing) {
        this.#failed(
          new Error(`Codex exited (${status.code}). Check codex login status and CODEX_BIN.`),
        );
      }
    }).catch((e) => this.#failed(e));
    const result = await this.call<{ userAgent: string }>("initialize", {
      clientInfo: { name: "codices", title: "Codices", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    await this.send({ method: "initialized" });
    return result;
  }

  call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 60000,
  ): Promise<T> {
    if (!this.connected) return Promise.reject(new Error("Codex is disconnected"));
    const id = ++this.#nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out. Codex may be starting or unavailable; try again.`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: (v) => resolve(v as T), reject, timer });
      this.send({ id, method, params }).catch((error) => {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      });
    });
  }

  async send(message: RpcMessage): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(message) + "\n");
    const writer = this.#writer;
    if (!writer || this.#closing) throw new Error("Codex is disconnected");
    const write = this.#writeChain.catch(() => {}).then(() => writer.write(bytes));
    this.#writeChain = write;
    await write;
  }

  async #read(stream: ReadableStream<Uint8Array>) {
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      buffer += decoder.decode(chunk, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let message: RpcMessage;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== undefined && !message.method) {
          const pending = this.#pending.get(Number(message.id));
          if (pending) {
            clearTimeout(pending.timer);
            this.#pending.delete(Number(message.id));
            if (message.error) {
              pending.reject(
                new RpcError(message.error.message, message.error.code, message.error.data),
              );
            } else pending.resolve(message.result);
          }
        } else this.onMessage(message);
      }
      if (buffer.length > 64 * 1024 * 1024) {
        throw new Error("Codex message exceeded transport limit");
      }
    }
  }

  #failed(error: Error) {
    if (this.#closing) return;
    this.#closing = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
    try {
      this.#child?.kill("SIGTERM");
    } catch { /* already exited */ }
    this.#child = null;
    this.onExit(error);
  }

  async close() {
    this.#closing = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Codices is shutting down"));
    }
    this.#pending.clear();
    const child = this.#child;
    if (!child) return;
    const pipeClosed = this.#writer?.close().catch(() => {});
    this.#writer = null;
    try {
      child.kill("SIGTERM");
    } catch { /* exited */ }
    this.#child = null;
    const force = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch { /* exited */ }
    }, 3000);
    try {
      await child.status.catch(() => {});
      await pipeClosed;
    } finally {
      clearTimeout(force);
    }
  }
}
