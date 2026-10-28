/** Run both local development processes and shut them down together. */
const children: Deno.ChildProcess[] = [];
let stopping = false;
let forceStop: ReturnType<typeof setTimeout> | undefined;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch { /* The process already exited. */ }
  }
  // Watch supervisors may stay alive after their application exits. Bound shutdown.
  forceStop = setTimeout(() => {
    for (const child of children) {
      try {
        child.kill("SIGKILL");
      } catch { /* Already exited. */ }
    }
  }, 3500);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) Deno.addSignalListener(signal, stop);

try {
  const backend = new Deno.Command(Deno.execPath(), {
    args: ["run", "--watch=src/server,src/shared", "-A", "src/server/main.ts"],
    env: { CODICES_DEV: "1" },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  children.push(backend);
  const frontend = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "npm:vite@7.1.12"],
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  children.push(frontend);
  console.log("Codices development UI: http://127.0.0.1:4311");
  const result = await Promise.race(children.map((child) => child.status));
  stop();
  await Promise.all(children.map((child) => child.status));
  Deno.exitCode = result.code;
} finally {
  stop();
  if (forceStop) clearTimeout(forceStop);
  for (const signal of ["SIGINT", "SIGTERM"] as const) Deno.removeSignalListener(signal, stop);
}
