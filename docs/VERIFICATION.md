# Verification

## Account billing dashboard

The sidebar billing panel has deterministic browser coverage for lazy loading, today/week/month
totals, 7/30/90-day ranges, Monday-based weekly grouping, token/credit chart selection, explicit
missing values, refresh errors and retry, modal focus and dismissal, and narrow/light layouts.
Opening the panel preserves drafts, chat order, widths, and focus without sending chat mutations.

Calendar tests cover year/month/week boundaries, DST-independent date arithmetic, partial coverage,
duplicate days, and exact summation of integer credit micros. Ledger tests cover private atomic
persistence, first-sample baselines, zero versus unavailable usage, concurrency, workspace identity,
offline/midnight/reset gaps, corrections and high-water recovery, unsupported units, and corrupt or
unwritable stores. HTTP/backend integration checks verify native account reads coalesce and cache,
history dates/unknown amounts survive normalization, and no turns or resumes are issued.

Read-only inspection of the installed runtime confirmed that `account/usage/read {}` returns daily
token history for the signed-in account, and that its workspace routing ID matches the native
rate-limit snapshot's account ID. Its schema exposes no dated credit or USD billing buckets. The
dashboard therefore labels locally observed counter changes separately from historical tokens.

Verified on 2026-10-30: `deno task verify` passed 113 tests and the production build. The full
browser suite passed, including account-change cache invalidation. A separate real-runtime/browser
check loaded native daily history, confirmed matching workspace IDs and the initial credit baseline,
rendered the dashboard, and read existing chats without sending messages. Use
`deno task test:runtime --billing` for the read-only account-history audit against a running server.

Dollar-conversion checks cover exact native credit/USD ratios, blended token estimates, large
integer values, rounding, missing data versus zero, and invalid custom rates. Backend fixtures
verify bounded metadata-only quote discovery, caches, optional failures, and account changes.
Browser checks exercise USD summaries/table/chart, historical token mode, current-period values with
native decimal precision, custom-rate persistence and reset, absent quotes, and isolation between
workspaces.

Verified on 2026-10-31: all 128 tests and the full browser suite passed. A separate real-account
server/browser check confirmed a native USD quote, billing-period conversion, historical token
conversion, and the USD chart without inference. `deno task test:runtime --billing --usd` requires a
native dollar quote when auditing a running account that supports it.

Checks performed on 28 October 2026 with Deno 2.8.1, Chrome 156, and the installed Codex
0.164.0-alpha.11.1 runtime.

## Automated checks

`deno task verify` checks formatting, lint, TypeScript, unit/integration tests, and the production
bundle. Tests cover JSON-RPC correlation, out-of-order replies, fragmented UTF-8, structured errors,
timeout/exit recovery, history without resume, thread ownership conflicts, independent profiles and
atomic persistence, request validation, default model/effort resolution, hostile HTTP origins/hosts,
bounded JSON, static path containment, SSE cleanup, and service-file quoting.

`deno task test:browser` uses deterministic fixtures in an isolated Chrome profile. It checks
existing conversations, multiple columns, per-chat settings, streaming, approvals/questions,
independent scroll, drafts/layout persistence, folder selection, resizing, and useful errors.
Keyboard checks use real browser key events: Enter sends exactly once, Shift+Enter inserts a new
line, and Enter during input-method composition does not send. Chat inputs also disable browser
spelling corrections and automatic capitalization. Fixtures live exclusively in the test runner;
production has no sample conversations.

## Installed runtime

With the app running:

```sh
deno task test:runtime
```

This read-only check validates the actual model catalog, paginates the saved chat list, reads a real
transcript without resuming it, and checks archived-chat visibility. The first run found four models
and 259 top-level saved chats. Internal subagent threads are intentionally excluded from the default
sidebar.

For an optional real inference check:

```sh
deno task test:runtime --inference
```

This creates two disposable read-only chats with separate model/effort profiles, sends a tiny
no-tools prompt, requires streamed output and terminal completion, reads the saved responses, and
archives only those verification chats. It uses the signed-in Codex account.

The implementation was tested with simultaneous `gpt-6-luna` / low and `gpt-6.1-sol` / medium
conversations. Both completed, streamed output, preserved their own profiles, and saved readable
transcripts. Six agent-message deltas were observed. The verification chats were archived.

The production browser was also opened against the real runtime: saved chats loaded from the local
API, without console errors. Screenshots from real chats are kept outside version control.

## Practical limits

A separate Codex client owns its in-memory execution and approvals. Codices reads that chat's saved
history and refreshes it; sending attempts a normal resume and preserves the runtime's writer lock.
No lock is removed or bypassed.

The integration was validated against the installed version above. The protocol is evolving; model
options are discovered at runtime, and unsupported interactive request formats stay visible and
safely cancellable via Stop rather than being automatically accepted.

Large transcripts load from the runtime in full, but the UI initially renders only recent activity
and offers earlier-history expansion. Folder selection uses the host operating system; on platforms
without a native picker, the built-in browser remains available.

## Deployed installation

The production bundle is served by the installed `io.codices.local` launch agent on loopback port
4310. Its health endpoint reports ready. After installing the service, the read-only runtime check
again found four models and 259 saved chats, and Chrome opened saved transcripts in separate columns
without browser errors. The full verification task passes **91 tests**. Development startup and the
Vite API proxy were also checked against the actual local runtime.

## Compact interface update

The browser suite also verifies a 200px sidebar, no global top toolbar, adjacent chat surfaces,
exact-cwd grouping and stable keyboard order, duplicate-folder-name disambiguation, persisted folder
collapse, dark and light surface colors, saved theme choice, and creating a chat in an existing
folder. The VS Code action is tested with a mock launcher: it is never called on page load or chat
creation, and an explicit click receives the correct cwd. Native command tests check canonical
directory validation and argument safety without launching the editor. The macOS application
registry confirms VS Code is installed.

The updated production service passed the read-only runtime check again. The service installer now
waits through launchd’s transient label-release window when replacing a running service.

## Document links and usage

The browser suite checks explicit Markdown links, file URLs, inline-code paths, and bare HTML
mentions; clicks route to the correct chat and document, external links stay external, missing files
show a useful error, and page load never launches a document. Native launch tests use a recording
launcher rather than opening the user’s browser. Tests validate real path resolution, spaces,
query/fragment preservation, line suffixes, invalid targets, and argument safety.

Usage checks cover cumulative snapshot replacement, last-request separation, missing-field handling,
UTF-8/truncated rollout tails, bounded and cached file reads, RPC request coalescing, account
credits, and backend-estimated USD/credits. Browser checks show counts and breakdowns, reported
estimates, unknown costs without fabricated zeros, live updates scoped to the correct chat, and
reload recovery. Token and billing reads do not run inference.

A read-only probe of the installed runtime confirmed existing-chat token snapshots, per-thread
backend estimates, and ChatGPT Business account limits. Account spend-control strings have no
documented currency unit in this protocol, so the UI displays their reported remaining percentage.

## Active-turn steering

Backend checks validate the steering payload and target, preserve chat profiles, reject external
writers and completed turns, and prevent concurrent conflicting submissions. The browser checks
Enter steering, a separate Stop button, updates within the same turn, independent drafts, and draft
retention if completion races submission. A later explicit send starts the next turn.

`deno task test:runtime --steering` creates one disposable read-only chat and immediately steers its
active turn with a tiny no-tools instruction. The real-runtime check passed with an accepted target,
one completed turn, saved steering input, and a response reflecting that input. The check archives
its test chat afterward and never interrupts other chats.

## Chat reordering

Unit checks cover moves within exact folders, whole-folder moves, insertion direction, unchanged
panel identity and widths, and invalid targets. Browser checks exercise drag events on the actual
headers: chats move within folders, folders move as groups, invalid and external drops do nothing,
drafts and focus stay intact, order survives reload, and number shortcuts use the reordered layout.

The Equal widths action is checked on wide and narrow windows, with the sidebar shown or hidden: its
collapsed icon stays visible, columns use the current available space, retain a readable minimum,
and preserve chat order, focus, and drafts. Equal widths survive a reload.

## Inline images

Image tests cover saved and live references, Markdown syntax, attachments and tool data, file
resolution, missing and invalid images, size limits, SVG isolation, cold-read coalescing, and newer
live items racing an older saved snapshot. Image requests never resume or start a conversation.

Browser checks decode real PNG bytes for saved plots, Markdown figures, user attachments, tool
results, and newly streamed image views. They cover enlargement and Escape, missing-file retry,
preserving an earlier reading position while an image loads, and keeping decoded images mounted
without refetching them when unrelated text continues streaming.

A read-only check against an existing saved conversation served its actual plot bytes, decoded the
plot inline, and opened the enlarged view inside Codices without browser exceptions.

## Empty-chat thinking settings

Backend tests cover metadata-only settings edits and first sends, selected profiles in creation
responses, and the runtime's unsupported history call before the first turn. Empty transcript
compatibility requires a matching header-only rollout; existing records, malformed or oversized
files, active chats, and unrelated failures cannot use that fallback.

The browser suite holds an initial history response while changing the thinking level. It verifies
the chosen settings appear immediately, older responses cannot undo a saved change, sending waits
for the save, reload preserves the level, and the first request uses the updated choice.

`deno task test:runtime --profiles` creates one disposable empty read-only chat, chooses non-default
thinking, edits and reopens it, and archives it without running inference. This real-runtime check
passed against the installed Codex version. Two tiny no-tools inference checks also completed and
saved their responses with independent model and thinking profiles.

## Approval modes

Permission tests cover the four runtime presets, automatic review as the new-chat default,
independent persistence, inherited legacy policies, immediate managed-chat changes, active-turn
reviewer changes, unsupported live methods, and rejected settings. Selecting a mode never sends a
synthetic approval response.

Browser checks cover the picker, per-chat isolation, model and thinking changes retaining the mode,
saved selections after reload, and active-turn notices. Pending changes survive reload without
dismissing an unresolved approval card. New controls wait for backend capability confirmation.

`deno task test:runtime --permissions` creates one disposable empty chat and verifies the default
and all four presets against actual `thread/settings/updated` notifications, including the reviewer
and sandbox. It runs no model or tool actions and archives its chat. This check passed, as did a
tiny read-only probe changing the reviewer during an active turn.
