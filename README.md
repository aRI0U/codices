# Codices

Codices is a local workspace for running Codex chats side by side. Open saved conversations or start
new ones, with a separate folder, model, reasoning level, and draft for each chat.

![Codices showing three side-by-side chats in two fictional project folders](docs/images/codices.png)

_The screenshot uses fictional projects and conversations._

## Quick start

On macOS or Linux, install Deno 2.8+ and sign in to Codex CLI. Codices can also discover the Codex
executable bundled with the VS Code extension. [Install Deno](https://deno.com/) ·
[Install and sign in to Codex](https://learn.chatgpt.com/docs/codex/cli)

Run these commands from the checkout.

```sh
deno task build
deno task start
```

Open <http://127.0.0.1:4310>. Pick a saved chat in the sidebar, use **+** beside a folder to start a
chat there, or use the top-left **+** to choose a different folder.

## What you can do

- **Work in parallel.** Resize chat columns, scroll each transcript independently, and drag chats or
  folders to reorder them. Use **Equal widths** to fit the open columns when space allows.
- **Give each chat its own settings.** Choose the model, reasoning level, and approval mode. New
  chats default to **Approve for me**, which uses Codex's automatic review with workspace-write
  sandboxing.
- **Follow and steer live work.** Read streaming responses, commands, diffs, and inline images.
  Answer approvals and questions in the chat. Send guidance during a turn or use **Stop** to
  interrupt it.
- **Pick up where you left off.** Search saved or archived chats. Codices restores open columns,
  widths, and unsent drafts after a reload.
- **Open a project in VS Code.** Click the code button beside its folder.
- **Switch between light and dark modes.** Use the theme button at the bottom of the sidebar.
  Codices remembers your choice.
- **Inspect usage.** View token totals and available Codex billing estimates per chat. Open
  **Billing** for account token history, tracked credits, and estimated costs where supported.

Codices reads saved conversations through your installed Codex app-server. Sending a message in a
saved chat resumes it, subject to Codex's ownership and permission rules. If another client is
running that chat, finish or stop its turn there first. Live approvals belong to the client running
the turn.

## Keyboard shortcuts

| Shortcut           | Action                                    |
| ------------------ | ----------------------------------------- |
| ⌘/Ctrl 1–8         | Focus a column                            |
| Enter              | Send or steer the active turn             |
| Shift Enter        | Insert a new line                         |
| ⌘/Ctrl N           | Open the new-chat launcher                |
| ⌘/Ctrl W           | Close focused column, preserving the chat |
| ⌘/Ctrl Shift A / R | Approve or reject a pending approval      |

## Local data

Codex manages authentication and transcripts in `CODEX_HOME` (normally `~/.codex`). Codices uses
your existing sign-in through the local app-server. It stores per-chat settings and observed billing
counters in `.data/` by default. Drafts and layout preferences stay in your browser.

Run Codices on a trusted single-user machine. Any local process that can reach the loopback server
can read your saved chats and start Codex work with your account. For access from another machine,
use an authenticated SSH tunnel. See [local deployment](docs/DEPLOYMENT.md).

## Run in the background

```sh
deno task build
deno task service:install
```

The optional user service runs through macOS launchd or Linux systemd. Remove it with
`deno task service:uninstall`. See [local deployment](docs/DEPLOYMENT.md) for settings, updates, and
logs.

## Development

```sh
deno task dev           # UI at http://127.0.0.1:4311
deno task verify        # Format, lint, types, tests, and production build
deno task test:browser  # Headless Chrome or Chromium with fictional data
```

Stop the background service before running development on the same backend port. The browser suite
uses an isolated profile and fixture server. See [verification](docs/VERIFICATION.md) and
[architecture](docs/ARCHITECTURE.md).

## License

Codices is released under the [MIT License](LICENSE).
