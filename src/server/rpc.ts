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
type Connection = {
  child: Deno.ChildProcess;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  writes: Promise<void>;
};

/** One serialized JSONL transport. The installed Codex process owns authentication and execution. */
export class CodexRpc {
  #connection: Connection | null = null;
  #reaping: Promise<void> | null = null;
  #nextId = 0;
  #pending = new Map<number, Pending>();
  onMessage: (message: RpcMessage) => void = () => {};
  onExit: (error: Error) => void = () => {};

  get connected() {
    return this.#connection !== null;
  }

  async start(binary: string) {
    if (this.#reaping) await this.#reaping;
    if (this.#connection) throw new Error("Codex is already running");
    const child = new Deno.Command(binary, {
      args: ["app-server", "--listen", "stdio://"],
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
      env: { RUST_LOG: "error" },
    }).spawn();
    const connection = { child, writer: child.stdin.getWriter(), writes: Promise.resolve() };
    this.#connection = connection;
    this.#read(connection).catch((error) => this.#failed(connection, error));
    // Drain stderr without retaining transcripts, paths, tokens, or other runtime context in logs.
    child.stderr.pipeTo(new WritableStream({ write() {} })).catch(() => {});
    child.status.then((status) => {
      this.#failed(
        connection,
        new Error(`Codex exited (${status.code}). Check codex login status and CODEX_BIN.`),
      );
    }).catch((error) => this.#failed(connection, error));
    try {
      const result = await this.call<{ userAgent: string }>("initialize", {
        clientInfo: { name: "codices", title: "Codices", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      if (this.#connection !== connection) throw new Error("Codex disconnected during startup");
      await this.send({ method: "initialized" });
      if (this.#connection !== connection) throw new Error("Codex disconnected during startup");
      return result;
    } catch (error) {
      if (this.#connection === connection) await this.close();
      throw error;
    }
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
    const connection = this.#connection;
    if (!connection) throw new Error("Codex is disconnected");
    const write = connection.writes.catch(() => {}).then(() => {
      if (this.#connection !== connection) throw new Error("Codex is disconnected");
      return connection.writer.write(bytes);
    });
    connection.writes = write;
    await write;
  }

  async #read(connection: Connection) {
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of connection.child.stdout) {
      if (this.#connection !== connection) return;
      buffer += decoder.decode(chunk, { stream: true });
      let index: number;
      while (this.#connection === connection && (index = buffer.indexOf("\n")) !== -1) {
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

  #failed(connection: Connection, error: Error) {
    if (this.#connection !== connection) return;
    this.#stop(connection, error);
    this.onExit(error);
  }

  #stop(connection: Connection, error: Error) {
    this.#connection = null;
    this.#reaping = this.#reap(connection).finally(() => {
      this.#reaping = null;
    });
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  close(): Promise<void> {
    if (this.#connection) this.#stop(this.#connection, new Error("Codices is shutting down"));
    return this.#reaping ?? Promise.resolve();
  }

  async #reap({ child, writer }: Connection) {
    const pipeClosed = writer.close().catch(() => {});
    try {
      child.kill("SIGTERM");
    } catch { /* exited */ }
    const force = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch { /* exited */ }
    }, 3000);
    try {
      await child.status.catch(() => {});
    } finally {
      clearTimeout(force);
    }
    await pipeClosed;
  }
}
