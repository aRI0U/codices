import { relative } from "node:path";
import { renderLaunchAgent, renderSystemdUnit, systemdQuote, xml } from "../scripts/service.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("launchd configuration safely quotes paths and preserves per-user execution", () => {
  const output = renderLaunchAgent({
    root: "/Users/test/A & B/<codices>",
    deno: "/opt/my tools/deno",
    logs: "/Users/test/Library/Logs/Codices",
    environment: { CODEX_BIN: '/tools/"codex"', CODICES_HOST: "127.0.0.1" },
  });
  assert(
    output.includes("/Users/test/A &amp; B/&lt;codices&gt;"),
    "Repository path must be XML escaped",
  );
  assert(output.includes("/tools/&quot;codex&quot;"), "Environment values must be XML escaped");
  assert(output.includes("<string>127.0.0.1</string>"), "Service must bind to loopback");
  assert(output.includes("<string>/opt/my tools/deno</string>"), "Arguments must preserve spaces");
  assert(!output.includes("UserName"), "Per-user service should not run as another user");
  assert(!output.includes("OPENAI_API_KEY"), "No API credentials should be generated");
});

Deno.test("systemd configuration escapes quotes, percent specifiers, and newlines", () => {
  assert(systemdQuote('path%name"\n') === '"path%%name\\"\\n"', "Escape systemd expansions");
  const output = renderSystemdUnit({
    root: "/home/test/a repo%20",
    deno: "/opt/bin/deno",
    environment: { CODEX_BIN: "/opt/bin/codex", CODICES_HOST: "127.0.0.1" },
  });
  assert(output.includes('WorkingDirectory="/home/test/a repo%%20"'), "Escape working directory");
  assert(output.includes('Environment="CODICES_HOST=127.0.0.1"'), "Bind to loopback");
  assert(output.includes("WantedBy=default.target"), "Use the per-user default target");
});

Deno.test("XML escaping handles all attribute-sensitive characters", () => {
  assert(xml("&<>\"'") === "&amp;&lt;&gt;&quot;&apos;", "Escape every XML delimiter");
});

// These installer checks run with isolated environment variables and never install a service.
async function installerDryRun(
  home: string,
  searchPath: string,
  explicit?: string,
) {
  const checkout = `${home}/checkout`;
  await Deno.mkdir(`${checkout}/scripts`, { recursive: true });
  await Deno.mkdir(`${checkout}/src/server`, { recursive: true });
  await Deno.mkdir(`${checkout}/dist`, { recursive: true });
  for (const path of ["scripts/service.ts", "src/server/config.ts"]) {
    await Deno.writeTextFile(
      `${checkout}/${path}`,
      await Deno.readTextFile(new URL(`../${path}`, import.meta.url)),
    );
  }
  await Deno.writeTextFile(`${checkout}/dist/index.html`, "<!doctype html>");
  const environment: Record<string, string> = {
    HOME: home,
    PATH: searchPath,
    DENO_NO_UPDATE_CHECK: "1",
  };
  if (explicit !== undefined) environment.CODEX_BIN = explicit;
  const result = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--no-config",
      "-A",
      `${checkout}/scripts/service.ts`,
      "install",
      "--dry-run",
    ],
    clearEnv: true,
    env: environment,
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(result.success, new TextDecoder().decode(result.stderr));
  return new TextDecoder().decode(result.stdout);
}

Deno.test("service installer leaves automatically discovered Codex unpinned", async () => {
  const home = await Deno.makeTempDir({ prefix: "codices-service-discovery-" });
  try {
    const binaryDirectory = `${home}/tools with spaces`;
    await Deno.mkdir(binaryDirectory);
    await Deno.writeTextFile(
      `${binaryDirectory}/codex`,
      "#!/bin/sh\nexit 0\n",
      { mode: 0o700 },
    );
    const body = await installerDryRun(
      home,
      `${relative(Deno.cwd(), binaryDirectory)}:/usr/bin:/bin`,
    );
    assert(
      !body.includes("CODEX_BIN"),
      "Automatic discovery must not become a permanent override",
    );
    assert(
      body.includes(binaryDirectory),
      "The executable search path must resolve relative entries and preserve spaces",
    );
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("service installer resolves and preserves an explicit relative Codex override", async () => {
  const home = await Deno.makeTempDir({ prefix: "codices-service-override-" });
  try {
    const binary = `${home}/selected codex`;
    await Deno.writeTextFile(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const relativeBinary = relative(Deno.cwd(), binary);
    const body = await installerDryRun(home, "/usr/bin:/bin", relativeBinary);
    assert(
      body.includes("CODEX_BIN"),
      "An explicit override must remain configured",
    );
    assert(
      body.includes(binary),
      "The persisted override must be absolute and preserve spaces",
    );
    assert(
      !body.includes(relativeBinary),
      "The persisted override must not depend on service cwd",
    );
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("an installed service discovers editor updates while older extensions are still present", async () => {
  const home = await Deno.makeTempDir({ prefix: "codices-service-upgrade-" });
  try {
    const arch = Deno.build.arch === "aarch64" ? "aarch64" : "x86_64";
    const platform = Deno.build.os === "darwin" ? "macos" : "linux";
    const tools = `${home}/bin`;
    await Deno.mkdir(tools);
    if (Deno.build.os === "darwin") await Deno.symlink("/usr/bin/id", `${tools}/id`);
    const extension = `${home}/.vscode/extensions`;
    const oldVersion = `${extension}/openai.chatgpt-26.930.22027`;
    const newVersion = `${extension}/openai.chatgpt-26.1001.51428`;
    const installVersion = async (directory: string) => {
      const bin = `${directory}/bin/${platform}-${arch}`;
      await Deno.mkdir(bin, { recursive: true });
      await Deno.writeTextFile(`${bin}/codex`, "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
    };
    await installVersion(oldVersion);
    const body = await installerDryRun(home, tools);
    assert(
      !body.includes("CODEX_BIN"),
      "An editor executable must not be pinned",
    );
    const path = body.match(
      Deno.build.os === "darwin"
        ? /<key>PATH<\/key><string>([^<]+)<\/string>/
        : /^Environment="PATH=([^"]+)"$/m,
    )?.[1];
    assert(path, "The service configuration supplies a search path");
    await installVersion(newVersion);
    const discovery = await new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "--no-config",
        'import { findCodex } from "./src/server/config.ts"; console.log(await findCodex());',
      ],
      cwd: `${home}/checkout`,
      clearEnv: true,
      env: { HOME: home, PATH: path },
      stdout: "piped",
      stderr: "piped",
    }).output();
    assert(discovery.success, new TextDecoder().decode(discovery.stderr));
    assert(
      new TextDecoder().decode(discovery.stdout).trim() ===
        `${newVersion}/bin/${platform}-${arch}/codex`,
      "The original service environment discovers the updated extension",
    );
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});
