# Verification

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
Fixtures live exclusively in the test runner; production has no sample conversations.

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
without browser errors. The full verification task passes **57 tests**. Development startup and the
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
backend estimates, and ChatGPT Business account limits. The installed Business Usage & Billing view
and official Codex status implementation confirm the monthly spend-control strings are credit
amounts for Business/Team; other workspace unit types retain percentage-only fallback.

## Remaining-credit priority

Five additional unit checks cover monthly credit caps, balance/zero/unlimited/unknown distinctions,
overage clamping, malformed values, quota windows, and unknown/USD plan fallback. The browser suite
verifies the remaining-credit action appears first, all panes share one initial account read,
account notifications update every footer, Business monthly credits include reset and limit/usage
details, and per-chat cost estimates stay in the details. Test fixtures use synthetic account
amounts.
