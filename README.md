# Codices

A local console for parallel Codex conversations. Keep multiple real chats open side by side, each
with its own folder, model, thinking level, input, and scroll position.

Codices connects to your installed Codex app-server and uses your existing login and history. It
does not need an API key or upload your chats to a separate service.

## Run

Requires [Deno 2](https://deno.com/) and a signed-in
[Codex installation](https://learn.chatgpt.com/docs/codex-cli). Codices also discovers the Codex
executable bundled with the VS Code extension.

```sh
deno task build
deno task start
```

Open **http://127.0.0.1:4310**. Existing chats are grouped by their working folder in the narrow
sidebar; open columns from the same folder stay together under a shared group label. Search or
browse archived chats, use **+** beside a folder to start another chat there, or the top-left **+**
to choose a different folder. Each chat keeps its own execution profile.

For development, `deno task dev` starts the API on 4310 and Vite on **4311** with hot reload. Stop
the production service before starting development on the same API port.

## What you can do

- Open resizable, adjacent chat columns grouped by folder; scroll each transcript independently.
- Use dark mode by default or switch to light mode from the sidebar footer. The choice is saved.
- Open a folder in VS Code from its group’s code button when needed; VS Code stays closed otherwise.
- Start chats in a folder using the native picker or the built-in folder browser; see Git branch
  information.
- Set model and thinking level per chat. Reopening a chat restores its profile.
- Choose an approval mode per chat. New chats default to **Approve for me**; Ask for approval, Full
  access, and Read only are also available.
- Read streaming responses, expandable tool calls, terminal output, and file diffs.
- Click mentioned HTML files to open them in your default browser, including relative file paths.
- See plots and image attachments inline; click an image to enlarge it inside Codices.
- See token totals and Codex-reported billing estimates below each chat; click for a breakdown,
  account limits, and available credit information.
- Open **Billing** in the sidebar for token history, daily/weekly charts, credit usage, and USD
  estimates.
- Answer approvals and questions inline, or stop a running turn.
- Send guidance while Codex works to steer its active turn without interrupting it.
- Drag chat titles to reorder chats within a folder; drag folder names to move whole groups.
- Find attention states, unread activity, and jump to the latest output without losing your place.
- Restore open panels, widths, and unsent drafts after a browser reload.
- Use **Equal widths** near the bottom of the sidebar to size open chat columns evenly. Its icon
  stays available when the sidebar is hidden and uses the current workspace width.

Existing chats open as saved history, without acquiring a writer lock. Codices refreshes visible
saved conversations. When you send a message, it resumes that conversation in its own runtime. A
chat actively owned by another Codex client must finish or stop there before it can continue here.
Another client's live approvals cannot be answered from this app. New chats and conversations
resumed here have live controls.

Models and effort choices come from your installed runtime. Account and workspace policy still
apply. A listed model is a catalog entry; a completed turn confirms inference access.

Token counts update from Codex events while a chat runs, with no extra model requests. Saved-chat
snapshots refresh every 30 seconds. Billing and account reads are cached and shared for a minute;
browser refresh pauses when the browser tab is hidden. Cost estimates come directly from Codex when
available and are labeled as estimates. Missing figures appear as unreported, not zero.

The sidebar billing panel shows today, this week, and this month, with daily or weekly breakdowns
over 7, 30, or 90 days. Token history comes from the account, including activity outside Codices;
dates retain the service's calendar labels. The panel also shows the current billing period's
reported spend counter and credit information.

For Business credit billing, Codices records changes to that counter once a minute while its server
runs, saving the resulting history locally across restarts. **Tracked credits** start with the first
baseline and reflect the UTC date a change was observed; accounting can arrive late. Initial totals,
offline gaps, resets, and intervals crossing midnight are never assigned to an invented spending
date. **Est. USD** converts recorded credits using the USD/credit ratio in a recent native Codex
billing estimate, with no fixed price assumed. The billing-period header uses the same conversion.
Choose **Token usage (approximate)** to convert historical tokens at that chat's blended USD rate;
different historical models and cache usage can change the true cost. **Conversion rate** offers
optional account-specific overrides saved in this browser. Missing usage stays unreported, and all
dollar values are estimates rather than invoice charges. These reads use no model tokens.

## Keyboard

| Shortcut           | Action                                    |
| ------------------ | ----------------------------------------- |
| ⌘/Ctrl 1–8         | Focus a column                            |
| Enter              | Send in the focused column                |
| Shift Enter        | Insert a new line                         |
| ⌘/Ctrl N           | Open new-chat launcher                    |
| ⌘/Ctrl W           | Close focused column, preserving the chat |
| ⌘/Ctrl Shift A / R | Approve / reject its pending approval     |

Chat inputs disable spellcheck, autocorrect, and automatic capitalization. While Codex is working,
Enter and the Send button steer that turn; Stop remains a separate action. If the turn finishes
before guidance is accepted, the draft stays available for another send.

Chat options also include Move chat left/right. Reordering preserves column widths and unsent
drafts, and the order is saved across reloads.

## Local deployment

```sh
deno task build
deno task service:install
```

Installs a user service through macOS launchd or Linux systemd. It starts after login, runs without
a terminal, and restarts on failure. `deno task service:uninstall` removes only that service. See
[deployment instructions](docs/DEPLOYMENT.md) for logs, configuration, updates, and an SSH tunnel.

The app deliberately binds to loopback. This service can read your local chat history and start
Codex work with your account; keep access local or use an authenticated SSH tunnel. Codex enforces
each thread's sandbox and approval policies.

## Repository

```text
src/client/       React interface and live transcript state
src/server/       HTTP API, JSONL Codex bridge, local profile store
src/shared/       Browser/server contracts
scripts/          Development, browser verification, service lifecycle
tests/            Protocol, persistence, security, service, browser checks
docs/             Architecture, deployment, implementation evidence
```

Codex owns transcripts and authentication in `CODEX_HOME` (normally `~/.codex`). Codices writes only
per-thread profiles to `.data/profiles.json`; browser layout, theme, collapsed folders, and drafts
stay in localStorage. Neither is committed. No authentication tokens are read into the browser or
copied into this repository.

## Verify

```sh
deno task verify
deno task test:browser
```

The browser suite uses an isolated headless Chrome profile with deterministic API fixtures. It does
not send messages to your real chats. See [verification notes](docs/VERIFICATION.md) for the real
runtime smoke test and known limits.

The integration follows the
[official Codex app-server protocol](https://learn.chatgpt.com/docs/app-server). The local
executable's schema is the authority for version-specific fields. See
[architecture](docs/ARCHITECTURE.md).
