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

New-chat responses include the resolved profile so the pane shows the selected thinking level
immediately. Successful settings saves invalidate older pending history reads, and sending waits for
a settings save to finish. Profile edits and first-send checks request thread metadata only; they do
not require the history store to be initialized.

For the runtime error `list_turns is not supported yet`, an empty-chat history read uses a narrow
compatibility check: metadata must describe an inactive chat with an empty preview, and its bounded
rollout must contain only the matching session header. Other history records or errors remain
errors; existing conversations are never substituted with an empty transcript.

The browser stores pane IDs, dimensions, drafts, and display preferences. Raw transcripts are loaded
from Codex and are not duplicated into the profile store.

## Events and controls

The API forwards raw lifecycle and item notifications. Browser reducers scope each event by thread
and turn, update items by ID, and display deltas without resuming history readers. Terminal
completion, failure, and interruption are separate outcomes. Approval requests are correlated with
their original RPC IDs and displayed only in the matching conversation. Only explicit user responses
release them.

Messages sent during managed work use `turn/steer` with the exact `expectedTurnId`; they append to
the current turn without starting another one or changing its model and effort. Steering uses the
same per-chat mutation lock as ordinary sends and profile changes. External writers cannot be
steered by this runtime. Stale turn targets return a conflict and preserve the browser draft;
completion never silently converts steering into a new turn.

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

The service relies on a trusted single-user machine. Local processes that can connect to the
loopback port have access to the console. The Vite development server limits file serving to the
frontend source, public assets, and dependencies.

Codices uses no shell interpolation for user folder paths or runtime commands. Codex's own policy
system handles execution permissions. New threads default to workspace-write with on-request
approvals routed to `auto_review`. The per-chat selector also provides manual review, full access,
and read-only presets. Older profiles without a selected mode retain their original runtime
permissions until the user chooses a preset.

Preset meanings follow the
[official permission-mode documentation](https://learn.chatgpt.com/docs/permission-modes).

Approval modes are saved alongside model and thinking settings. Creation, resume, and turn requests
apply explicit runtime policies for a selected preset. Managed chats also use
`thread/settings/update`; reviewer changes during work target the active turn through
`turn/settings/update`. Sandbox changes during a turn and unsupported live updates show a next-turn
notice that survives browser reloads. Policy rejections remain errors and do not save a false
selection. Approval cards are never automatically accepted by Codices; automatic review stays within
the Codex runtime. A send uses the current saved approval mode even if its browser tab has an older
copy of the profile.

The bootstrap response advertises approval-mode support so a newer frontend does not display those
controls while an older backend is still running during an update.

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

Chat titles are drag handles for ordering panes within a folder; folder names move whole groups.
Both operations update the existing saved panel layout while preserving pane IDs, widths, and
drafts. Drops use an internal drag source, exact cwd identity, and a before/after insertion edge.
Cross-folder chat drops and external content cannot change the layout. Chat menu actions provide the
same within-folder moves without dragging. Number shortcuts follow the resulting visible order.

The explicit `POST /api/open-vscode` action validates and canonicalizes an existing directory before
passing it as one argument to the operating system’s editor launcher. It never uses shell text.
Loading history and creating chats do not invoke the editor.

## HTML documents

A small Markdown transform links local HTML mentions in prose and inline code, while explicit links
and file-change paths use the same click handler. Fenced source code remains literal. Remote web
links keep their normal navigation behavior. The explicit POST action looks up the thread’s actual
cwd without resuming it, resolves the document against that folder, validates a real HTML file, and
passes its encoded file URL to the native browser launcher as one argument. Files are never served
on the Codices origin; relative CSS, scripts, and images resolve beside the document as usual.

## Inline images

Image-view tools, local image attachments, embedded tool images, and Markdown figures render in the
transcript. Previews load lazily, fit the chat width, and open in a native dialog for a larger view.
Missing files show a retry action. Image loads keep following the bottom only when the reader was
already there.

A shared extractor identifies explicit image sources in each item. The image endpoint accepts a
thread ID, item ID, and image index; it never accepts a filesystem path from the browser. Saved
history and live item events populate a bounded reference cache without resuming conversations. The
reader accepts local image files or embedded image data, checks their format and size, and serves at
most 32 MiB. SVG responses use a sandboxed content policy so opening an image document cannot
execute scripts. Automatic local previews of Markdown and tool-result references stay inside the
canonical chat workspace. Remote images remain external links.

## Token usage and billing

Live `thread/tokenUsage/updated` snapshots replace cumulative totals. Existing chats use a bounded
read of the last 2 MiB of their server-returned rollout path, extracting only the latest token-count
record. Size/mtime caching and coalescing avoid rereading unchanged files. No transcript text is
retained in that cache. Missing counts remain unknown. Cached input is a subset of input, and
reasoning output is a subset of output, so the interface does not double-count either.

The installed runtime supports `account/usage/read` with a thread ID and returns estimated usage
credits and optional USD in micros. These backend estimates supply the cost display; Codices does
not calculate costs from a model rate table. Account limits and credit details come from
`account/rateLimits/read`. Both optional routes fail independently of the main chat connection. RPC
reads coalesce and cache for 60 seconds, including unavailable responses.

The browser consumes existing live events without extra model calls, refreshes saved snapshots every
30 seconds and managed snapshots every minute while visible, and refreshes after completion. Account
details are fetched on demand and refreshed each minute while open. Billing estimates may lag live
token counts and are distinct from an invoice. All telemetry calls are reads.

Protocol and billing semantics follow the
[official app-server documentation](https://learn.chatgpt.com/docs/app-server) and
[ChatGPT Work usage and cost](https://learn.chatgpt.com/docs/enterprise/chatgpt-work-usage-and-cost).

### Account history

The sidebar dashboard reads `GET /api/billing/history`. It combines native `account/usage/read {}`
daily token buckets with account limits and a small persistent credit ledger. Native dates are
preserved, duplicate buckets replace earlier buckets, and missing counts remain unknown.
Monday-based weekly totals use calendar arithmetic independent of daylight-saving changes. The
dashboard fetches only while open, shares a one-minute cache, and supports 7/30/90-day views.

The local runtime does not expose the native web billing page's historical daily credit/USD
breakdown. Codices never spreads a whole-chat estimate across dates or applies API prices to a
ChatGPT subscription. Business account usage counters are credits; the native `ent26` counter is
USD. Other plans retain unknown units. Credit consumption is distinct from an invoiced charge.

While the server runs, the existing cached `account/rateLimits/read` is sampled once a minute.
Notifications also contribute actual counter samples. `billing-history.json` stores only SHA-256
account/workspace fingerprints, baseline counters, and observed daily deltas, using private atomic
writes. Stable workspace IDs from the rate snapshot and account routing must agree; without an ID,
persisted attribution is disabled. The first observation is only a baseline. Subsequent increases
are recorded only between adjacent samples within five minutes, the same billing period, and the
same UTC day. Offline gaps, midnight boundaries, and period changes update the baseline without
assigning unknown usage to a date. Decimal counters are rounded to micros with integer arithmetic
before differences are taken. Per-period high-water marks prevent correction/recovery or stale
period samples from counting the same credits twice.

These figures are labeled **Tracked credits** and use observation dates; delayed upstream accounting
can refer to earlier activity. The ledger retains up to 400 dates per account and 32 account
fingerprints, validates bounded reads, and disables writes if corrupted instead of destroying the
previous store. Account changes invalidate billing caches, and in-flight reads cannot populate the
new account's history. All sampling is read-only and requires no inference.

### Dollar conversion

The account history response optionally includes a native USD quote: the integer credit/USD micros
from one matching native thread-billing result, its aggregate token count when every group reports
one, and a fetch timestamp. No chat text, title, ID, or path enters the quote. Fresh per-chat
billing is reused; otherwise a bounded metadata listing and at most three optional billing reads
find a valid pair. Quotes, including unavailable results, coalesce and cache for five minutes within
the account/workspace generation. Reconnects and account changes invalidate them. Failure to obtain
a quote does not hide the token history.

The browser converts observed credit counters with the native USD/credit ratio. An optional token
mode applies that same chat's blended USD/token ratio to historical totals and explicitly labels the
unknown historical model/cache mix. Ratios use integer arithmetic through the final micro-dollar
rounding; there is no fixed credits-to-dollar constant or assumed model price. Daily/weekly table
values, chart bars, and today/week/month summaries use the selected basis. The billing-period header
always uses its native spend unit rather than a token total.

Users may override USD per credit or USD per million tokens. Overrides and the selected basis are
browser-local and scoped by auth type and stable workspace account ID; without that ID, they remain
ephemeral. Invalid rates never become zero costs. A native-pricing reset clears only the selected
override. All dollar conversions remain estimates, not issued invoice charges.
