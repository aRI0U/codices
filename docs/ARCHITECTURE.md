# Architecture

## One local runtime, many conversations

The browser uses a same-origin HTTP API and an SSE connection. A single Deno process launches one
`codex app-server --listen stdio://` child. JSON-RPC requests share a serialized writer; responses
are matched by ID and unsolicited notifications fan out to browser sessions. Each agent thread
retains its own runtime state, folder, sandbox, model, and reasoning effort.

Codices does not implement a replacement inference client. Authentication and credential renewal
remain within the installed Codex runtime. It inherits `CODEX_HOME` and never reads `auth.json` or
sends auth tokens to the browser.

## History and ownership

`thread/list` requests all model providers and explicit top-level source kinds, with updated-time
sorting, search, pagination, archive filtering, and `useStateDbOnly`. Subagents are opt-in at the
API, so thousands of internal agent threads do not crowd the chat list. `thread/read` with
`includeTurns` reads history without a resume operation.

A thread is resumed only on an explicit message send. Resume failures caused by another writer
become an actionable conflict response; Codices never deletes locks, rewrites rollout files, or
steals a running conversation. Stored external conversations refresh while visible. This provides
persisted activity, not access to another process's in-memory stream or approvals.

The current runtime's `thread/read` hydrates full history. A future integration can move to
`thread/turns/list` and `thread/items/list` for very large conversations when the installed protocol
exposes consistent pagination across versions.

## Profiles

Per-thread profiles live in an atomic JSON file with restrictive permissions. Writes serialize,
write a temporary sibling, and rename it into place. Existing model/effort metadata supplies the
initial profile. Defaults resolve to explicit catalog values when saved, so later changes to a
runtime default do not silently change an existing chat. Changing a selector updates only that
thread's Codices profile; the next turn sends the explicit model and effort to Codex. This avoids
taking ownership just to change a UI preference. No global mutable model selection exists.

The browser stores pane IDs, dimensions, drafts, and display preferences. Raw transcripts are loaded
from Codex and are not duplicated into the profile store.

## Events and controls

The API forwards raw lifecycle and item notifications. Browser reducers scope each event by thread
and turn, update items by ID, and display deltas without resuming history readers. Terminal
completion, failure, and interruption are separate outcomes. Approval requests are correlated with
their original RPC IDs and displayed only in the matching conversation. Only explicit user responses
release them.

Command and file approvals use exact protocol decisions. Structured questions return answers by
question ID. Permissions approve only the requested permission object for the current turn. Unknown
request formats cannot grant access; stop is available to cancel safely. Pending requests replay to
SSE clients after a browser reconnect. Process failure clears runtime ownership and requires
reconnecting, then reopening saved history.

## Local boundary

HTTP binds to a loopback address and rejects unexpected Host headers, untrusted origins, cross-site
fetches, unsupported methods, non-JSON mutations, oversized bodies, and invalid request objects. It
sends no CORS opt-in. Browser content uses a same-origin CSP, no framing, no raw Markdown HTML, and
no arbitrary filesystem HTTP endpoint. The folder browser lists directories and Git metadata only;
the static server serves the production bundle with canonical-path checks.

Codices uses no shell interpolation for user folder paths or runtime commands. Codex's own policy
system handles execution permissions. New threads default to workspace-write with on-request
approvals, with a read-only option in the launcher. Existing threads retain their original policies
when resumed.

## Deployment choice

A local user service matches the product: the runtime needs this machine's workspaces and Codex
history. A static cloud deployment would not have those resources. Launchd/systemd, loopback, an
optional SSH tunnel, one compiled frontend directory, and no database service keep startup and
updates reproducible.

## Folder groups, appearance, and editor access

Sidebar history and open columns group by the complete cwd string; shared basenames do not merge
different folders. Labels include parent path context only when needed. Grouping keeps panel order
within each folder and keyboard shortcuts follow the displayed order. Theme and collapsed-folder
preferences are browser-local. Dark is the initial theme; all surfaces use shared semantic tokens
for both dark and light modes.

The explicit `POST /api/open-vscode` action validates and canonicalizes an existing directory before
passing it as one argument to the operating system’s editor launcher. It never uses shell text.
Loading history and creating chats do not invoke the editor.
