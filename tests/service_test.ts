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
