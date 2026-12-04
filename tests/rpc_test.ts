import { CodexRpc, RpcError } from "../src/server/rpc.ts";
import { join } from "node:path";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function rejects(promise: Promise<unknown>, pattern: RegExp) {
  try {
    await promise;
  } catch (error) {
    assert(error instanceof Error && pattern.test(error.message), `Unexpected rejection: ${error}`);
    return error;
  }
  throw new Error("Expected rejection");
}
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

async function runtime() {
  const directory = await Deno.makeTempDir({ prefix: "codices-rpc-test-" });
  const source = join(directory, "mock.ts");
  const stopped = join(directory, "stopped");
  await Deno.writeTextFile(
    source,
    `
const encoder = new TextEncoder();
function send(value) { Deno.stdout.writeSync(encoder.encode(JSON.stringify(value) + "\\n")); }
let buffer = "";
for await (const chunk of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
  buffer += chunk;
  while (buffer.includes("\\n")) {
    const i = buffer.indexOf("\\n");
    const message = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
    if (!message.id) continue;
    if (message.method === "initialize") send({ id:message.id, result:{userAgent:"test-runtime"} });
    else if (message.method === "delay") setTimeout(() => send({id:message.id,result:message.params.value}), message.params.ms);
    else if (message.method === "failure") send({id:message.id,error:{code:409,message:"Thread is busy",data:{threadId:"busy"}}});
    else if (message.method === "notify") { send({method:"turn/started",params:{threadId:"alpha"}}); send({id:message.id,result:{ok:true}}); }
    else if (message.method === "request") { send({id:"approve-1",method:"item/commandExecution/requestApproval",params:{threadId:"alpha",command:"test"}}); send({id:message.id,result:{ok:true}}); }
    else if (message.method === "notify-twice") {
      const batch = ["first", "second"].map((method) => JSON.stringify({method}) + "\\n").join("");
      Deno.stdout.writeSync(encoder.encode(batch));
    }
    else if (message.method === "wait-to-stop") {
      setInterval(() => {}, 1000);
      Deno.addSignalListener("SIGTERM", () => setTimeout(() => {
        Deno.writeTextFileSync(${JSON.stringify(stopped)}, "stopped");
        Deno.exit(0);
      }, 100));
      send({method:"mock/connectionError"});
    }
    else if (message.method === "exit") Deno.exit(7);
    else if (message.method === "never") { /* intentionally unanswered */ }
    else if (message.method === "fragment") {
      const output = JSON.stringify({id:message.id,result:{unicode:"café λ"}}) + "\\n";
      const bytes = encoder.encode(output);
      Deno.stdout.writeSync(bytes.slice(0, 10));
      setTimeout(() => Deno.stdout.writeSync(bytes.slice(10)), 5);
    } else send({id:message.id,result:message.params});
  }
}
`,
  );
  const binary = join(directory, "mock-codex");
  await Deno.writeTextFile(
    binary,
    `#!/bin/sh\nexec ${quote(Deno.execPath())} run --no-config -A ${quote(source)} "$@"\n`,
    { mode: 0o700 },
  );
  const rpc = new CodexRpc();
  await rpc.start(binary);
  return {
    rpc,
    binary,
    stopped,
    async close() {
      await rpc.close();
      await Deno.remove(directory, { recursive: true });
    },
  };
}

Deno.test("RPC correlates simultaneous out-of-order replies and fragmented UTF-8 output", async () => {
  const { rpc, close } = await runtime();
  try {
    const slow = rpc.call<string>("delay", { value: "slow", ms: 30 });
    const fast = rpc.call<string>("delay", { value: "fast", ms: 1 });
    assert(await fast === "fast", "Fast request must resolve to its own result");
    assert(await slow === "slow", "Slow request must resolve to its own result");
    const fragmented = await rpc.call<{ unicode: string }>("fragment");
    assert(fragmented.unicode === "café λ", "Decode messages across arbitrary transport chunks");
  } finally {
    await close();
  }
});

Deno.test("RPC preserves structured failures and forwards notifications and approval requests", async () => {
  const { rpc, close } = await runtime();
  try {
    const messages: { method?: string; id?: string | number }[] = [];
    rpc.onMessage = (message) => messages.push(message);
    const error = await rejects(rpc.call("failure"), /Thread is busy/);
    assert(error instanceof RpcError && error.code === 409, "Preserve server error code");
    assert(
      (error.data as { threadId: string }).threadId === "busy",
      "Preserve structured error details",
    );
    await rpc.call("notify");
    await rpc.call("request");
    assert(messages.some((message) => message.method === "turn/started"), "Forward live events");
    assert(
      messages.some((message) => message.id === "approve-1"),
      "Server requests must not be consumed as replies",
    );
  } finally {
    await close();
  }
});

Deno.test("RPC timeout is recoverable and process exit rejects pending calls", async () => {
  const { rpc, close } = await runtime();
  try {
    await rejects(rpc.call("never", {}, 15), /timed out/);
    const afterTimeout = await rpc.call<{ value: number }>("echo", { value: 3 });
    assert(afterTimeout.value === 3, "A timed-out request must not poison the transport");
    const pending = rejects(rpc.call("never"), /Codex exited/);
    const exit = rejects(rpc.call("exit"), /Codex exited/);
    await Promise.all([pending, exit]);
    assert(!rpc.connected, "Exited runtime must be disconnected");
    await rejects(rpc.call("echo"), /disconnected/);
  } finally {
    await close();
  }
});

Deno.test("RPC restart waits for a failed runtime to exit before accepting replacement replies", async () => {
  const { rpc, binary, stopped, close } = await runtime();
  try {
    const exits: string[] = [];
    rpc.onExit = (error) => exits.push(error.message);
    rpc.onMessage = (message) => {
      if (message.method === "mock/connectionError") throw new Error("Fixture transport failure");
    };
    await rejects(rpc.call("wait-to-stop"), /Fixture transport failure/);
    const started = await rpc.start(binary);
    assert(started.userAgent === "test-runtime", "The replacement runtime should initialize");
    assert(await Deno.readTextFile(stopped) === "stopped", "The previous child must be reaped");
    const echoed = await rpc.call<{ value: string }>("echo", { value: "replacement" });
    assert(echoed.value === "replacement", "The replacement runtime should stay connected");
    assert(exits.length === 1, "The old runtime's exit must not fail the replacement");
  } finally {
    await close();
  }
});

Deno.test("RPC stops forwarding a child's buffered notifications once it disconnects", async () => {
  const { rpc, close } = await runtime();
  try {
    const messages: string[] = [];
    rpc.onMessage = ({ method }) => {
      if (method) messages.push(method);
      if (method === "first") void rpc.close();
    };
    await rejects(rpc.call("notify-twice"), /shutting down/);
    await rpc.close();
    assert(messages.join(",") === "first", "Ignore notifications buffered by the closing child");
  } finally {
    await close();
  }
});
