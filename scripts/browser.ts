/** Minimal Chrome DevTools client for local browser verification; no extra runtime dependencies. */
import { join } from "node:path";

interface Reply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
  method?: string;
  params?: Record<string, unknown>;
}

export class Browser {
  readonly errors: string[] = [];
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private constructor(
    private process: Deno.ChildProcess,
    private socket: WebSocket,
    private profile: string,
  ) {
    socket.addEventListener("message", (event) => {
      const message: Reply = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const request = this.pending.get(message.id);
        if (!request) return;
        clearTimeout(request.timer);
        this.pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result ?? {});
      } else if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(JSON.stringify(message.params));
      } else if (
        message.method === "Runtime.consoleAPICalled" && message.params?.type === "error"
      ) {
        this.errors.push(JSON.stringify(message.params));
      }
    });
    socket.addEventListener("close", () => {
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error("Browser connection closed"));
      }
      this.pending.clear();
    });
  }

  static async launch(): Promise<Browser> {
    const candidates = [
      Deno.env.get("CHROME_BIN"),
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ].filter((value): value is string => !!value);
    let executable: string | undefined;
    for (const candidate of candidates) {
      try {
        if ((await Deno.stat(candidate)).isFile) {
          executable = candidate;
          break;
        }
      } catch { /* Try next installation. */ }
    }
    if (!executable) throw new Error("Chrome not found. Set CHROME_BIN to its executable path.");
    const profile = await Deno.makeTempDir({ prefix: "codices-browser-" });
    const process = new Deno.Command(executable, {
      args: [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
    try {
      let port = "";
      for (let i = 0; i < 200; i++) {
        try {
          port = (await Deno.readTextFile(join(profile, "DevToolsActivePort"))).split("\n")[0];
        } catch { /* Chrome is starting. */ }
        if (port) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!port) throw new Error("Chrome did not expose its debugging endpoint.");
      const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
        method: "PUT",
      });
      const target = await response.json() as { webSocketDebuggerUrl: string };
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), { once: true });
        socket.addEventListener("error", () => reject(new Error("Unable to connect to Chrome")), {
          once: true,
        });
      });
      const browser = new Browser(process, socket, profile);
      await browser.send("Runtime.enable");
      await browser.send("Page.enable");
      await browser.send("Emulation.setDeviceMetricsOverride", {
        width: 1600,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      return browser;
    } catch (error) {
      try {
        process.kill("SIGKILL");
      } catch { /* Already exited. */ }
      await process.status;
      await Deno.remove(profile, { recursive: true });
      throw error;
    }
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome command timed out: ${method}`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(`Browser evaluation failed: ${JSON.stringify(result.exceptionDetails)}`);
    }
    return (result.result as { value: T }).value;
  }

  async waitFor(expression: string, message: string, timeout = 20000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await this.evaluate<boolean>(`Boolean(${expression})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const body = await this.evaluate<string>("document.body.innerText");
    throw new Error(`${message}\nVisible page:\n${body.slice(0, 4000)}`);
  }

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
    await this.waitFor('document.readyState === "complete"', "Page did not finish loading");
  }

  async click(selector: string): Promise<void> {
    await this.evaluate(
      `(() => { const element = document.querySelector(${
        JSON.stringify(selector)
      }); if (!element) throw new Error("Missing element"); element.click(); })()`,
    );
  }

  async fill(selector: string, value: string): Promise<void> {
    await this.evaluate(
      `(() => { const element = document.querySelector(${
        JSON.stringify(selector)
      }); if (!element) throw new Error("Missing input"); element.focus(); element.select(); })()`,
    );
    await this.send("Input.insertText", { text: value });
  }

  async select(selector: string, value: string): Promise<void> {
    await this.evaluate(
      `(() => { const element = document.querySelector(${
        JSON.stringify(selector)
      }); if (!element) throw new Error("Missing select"); element.value = ${
        JSON.stringify(value)
      }; element.dispatchEvent(new Event("change", {bubbles:true})); })()`,
    );
  }

  async screenshot(path: string): Promise<void> {
    const result = await this.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    const bytes = Uint8Array.from(
      atob(result.data as string),
      (character) => character.charCodeAt(0),
    );
    await Deno.writeFile(path, bytes);
  }

  async close(): Promise<void> {
    this.socket.close();
    try {
      this.process.kill("SIGTERM");
    } catch { /* Already exited. */ }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.process.status,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          try {
            this.process.kill("SIGKILL");
          } catch { /* Already exited. */ }
          resolve();
        }, 3000);
      }),
    ]);
    if (timer) clearTimeout(timer);
    await this.process.status;
    // Chrome sometimes leaves a short-lived profile-lock helper behind.
    try {
      await Deno.remove(this.profile, { recursive: true });
    } catch { /* OS temp cleanup can reclaim it. */ }
  }
}
