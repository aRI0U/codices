/** Install Codices as a local per-user service. Never installs a system service. */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findCodex } from "../src/server/config.ts";

export const SERVICE_LABEL = "io.codices.local";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const home = Deno.env.get("HOME") ?? "";

export function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function renderLaunchAgent(options: {
  root: string;
  deno: string;
  logs: string;
  environment: Record<string, string>;
}): string {
  const env = Object.entries(options.environment).map(([key, value]) =>
    `    <key>${xml(key)}</key><string>${xml(value)}</string>`
  ).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(options.deno)}</string><string>run</string><string>-A</string>
    <string>${xml(join(options.root, "src/server/main.ts"))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(options.root)}</string>
  <key>EnvironmentVariables</key><dict>
${env}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(join(options.logs, "codices.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(options.logs, "codices.error.log"))}</string>
</dict></plist>
`;
}

export function systemdQuote(value: string): string {
  // systemd expands % specifiers, including inside quoted strings.
  return `"${
    value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll(
      "\n",
      "\\n",
    )
  }"`;
}

export function renderSystemdUnit(options: {
  root: string;
  deno: string;
  environment: Record<string, string>;
}): string {
  const environment = Object.entries(options.environment).map(([key, value]) =>
    `Environment=${systemdQuote(`${key}=${value}`)}`
  ).join("\n");
  return `[Unit]
Description=Codices local Codex console
After=network.target

[Service]
Type=simple
WorkingDirectory=${systemdQuote(options.root)}
ExecStart=${systemdQuote(options.deno)} run -A ${
    systemdQuote(join(options.root, "src/server/main.ts"))
  }
${environment}
Restart=on-failure
RestartSec=5
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
}

async function command(binary: string, args: string[], allowFailure = false) {
  const output = await new Deno.Command(binary, { args, stdout: "piped", stderr: "piped" })
    .output();
  if (!output.success && !allowFailure) {
    throw new Error(`${binary} failed: ${new TextDecoder().decode(output.stderr).trim()}`);
  }
  return output;
}

async function main() {
  const action = Deno.args[0];
  if (action !== "install" && action !== "uninstall") {
    throw new Error("Usage: deno task service:install | deno task service:uninstall");
  }
  if (!home) throw new Error("HOME is required to install a per-user service.");
  if (Deno.build.os !== "darwin" && Deno.build.os !== "linux") {
    throw new Error(
      "Automatic service installation supports macOS launchd and Linux systemd only.",
    );
  }
  const mac = Deno.build.os === "darwin";
  const servicePath = mac
    ? join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`)
    : join(home, ".config", "systemd", "user", "codices.service");
  const uid = mac ? new TextDecoder().decode((await command("id", ["-u"])).stdout).trim() : "";
  if (action === "uninstall") {
    if (mac) await command("launchctl", ["bootout", `gui/${uid}/${SERVICE_LABEL}`], true);
    else await command("systemctl", ["--user", "disable", "--now", "codices.service"], true);
    try {
      await Deno.remove(servicePath);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    if (!mac) await command("systemctl", ["--user", "daemon-reload"]);
    console.log("Codices service removed. Chat history and app preferences were preserved.");
    return;
  }
  if (!await exists(join(root, "dist", "index.html"))) {
    throw new Error(
      "Production assets are missing. Run `deno task build` before installing the service.",
    );
  }
  const codex = resolve(await findCodex());
  if (!await exists(codex)) {
    throw new Error("CODEX_BIN must point to an installed Codex executable.");
  }
  // Keep relative PATH entries usable when the service runs from the checkout.
  const searchPath = (Deno.env.get("PATH") ?? "/usr/bin:/bin").split(":")
    .map((directory) => resolve(directory)).join(":");
  const environment: Record<string, string> = {
    PATH: searchPath,
    HOME: home,
    CODICES_HOST: "127.0.0.1",
    CODICES_PORT: Deno.env.get("CODICES_PORT") ?? "4310",
    CODICES_DATA_DIR: resolve(Deno.env.get("CODICES_DATA_DIR") ?? join(root, ".data")),
  };
  // Discover Codex at each service start; editor extension paths change on upgrades.
  // Preserve a pin only when the user explicitly selected it.
  if (Deno.env.get("CODEX_BIN")) environment.CODEX_BIN = codex;
  if (Deno.env.get("CODEX_HOME")) environment.CODEX_HOME = Deno.env.get("CODEX_HOME")!;
  const logs = mac
    ? join(home, "Library", "Logs", "Codices")
    : join(home, ".local", "state", "codices");
  const options = { root, deno: Deno.execPath(), logs, environment };
  const body = mac ? renderLaunchAgent(options) : renderSystemdUnit(options);
  if (Deno.args.includes("--dry-run")) {
    console.log(body);
    return;
  }
  await Deno.mkdir(dirname(servicePath), { recursive: true });
  await Deno.mkdir(logs, { recursive: true });
  await Deno.writeTextFile(servicePath, body, { mode: 0o600 });
  if (mac) {
    await command("launchctl", ["bootout", `gui/${uid}/${SERVICE_LABEL}`], true);
    // launchd can release the old label just after bootout returns. Retry only
    // the transient I/O error while that previous instance finishes shutting down.
    let started = false;
    for (const delay of [0, 150, 350, 750, 1500, 2500]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const result = await command("launchctl", ["bootstrap", `gui/${uid}`, servicePath], true);
      if (result.success) {
        started = true;
        break;
      }
      const message = new TextDecoder().decode(result.stderr).trim();
      if (result.code !== 5 && !message.includes("Bootstrap failed: 5")) {
        throw new Error(`launchctl bootstrap failed: ${message}`);
      }
    }
    if (!started) {
      throw new Error("launchd could not restart Codices. Retry deno task service:install.");
    }
  } else {
    await command("systemctl", ["--user", "daemon-reload"]);
    await command("systemctl", ["--user", "enable", "--now", "codices.service"]);
    await command("systemctl", ["--user", "restart", "codices.service"]);
  }
  console.log(`Codices installed: http://127.0.0.1:${environment.CODICES_PORT}`);
  console.log(`Service: ${servicePath}`);
  console.log(`Logs: ${logs}`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exitCode = 1;
  }
}
