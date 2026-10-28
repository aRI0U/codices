# Codices implementation plan

Build a local console with N independently scrollable, resizable Codex conversations. The launcher
opens existing chats or starts one in a chosen folder. Each thread owns its model and thinking
settings. Live output, tool calls, approvals, attention states, and keyboard navigation belong in
the actual conversation panes.

## Architecture decision

Deno 2 + TypeScript for one local HTTP service and its Codex app-server child; React + Vite for the
browser. No cloud relay, copied credentials, custom model API client, or database migration of Codex
history. The installed Codex runtime owns authentication, history, execution, and policy
enforcement. Codices stores only UI preferences and per-thread overrides in its own ignored data
directory.

The service binds to loopback and validates Host/Origin. Read history without resuming threads.
Resume only when explicitly sending, preserve other clients' writer locks, and show useful ownership
conflicts. Poll visible external threads for fresh history while using app-server notifications for
managed threads. Never infer successful execution from text streaming alone.

## Acceptance

- Existing local threads are discoverable, searchable, and open with actual transcripts.
- New folder-based chats, model and reasoning selection, and persisted per-chat profiles work.
- Streaming, independent scroll, new-event indicator, interrupt, tool output, and interactive
  requests work.
- Multiple simultaneous chats preserve independent state and settings.
- Reconnect, errors, busy ownership, and server restart are visible and recoverable.
- Type check, meaningful protocol/security tests, production build, browser checks, and a real
  runtime smoke test pass.
- README, architecture notes, and repeatable local deployment instructions match the final
  implementation.

## Completed

All acceptance checks above are implemented and verified. The final source is split into focused
client components, a small HTTP/protocol backend, shared contracts, standalone service tooling, and
deterministic tests. `deno task verify` passes 38 tests and the production build. The browser suite
passes, and the installed Codex runtime passed concurrent real inference with separate profiles. The
macOS user service is installed and healthy at `http://127.0.0.1:4310`.

See [verification evidence](VERIFICATION.md) and [deployment](DEPLOYMENT.md) for reproducible
checks, operational details, and the boundary around chats still running in another client.
