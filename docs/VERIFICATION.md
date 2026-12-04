# Verification

## Automated checks

```sh
deno task verify
deno task test:browser
```

`verify` checks formatting, lint, TypeScript, unit and integration tests, and the production build.
The browser suite uses an isolated headless Chrome profile and a local fixture server. It exercises
chat history, streaming, approvals, steering, per-chat settings, saved drafts and layouts, folder
selection, inline images, and billing without accessing your Codex account or chat history. Set
`CHROME_BIN` if Chrome or Chromium is installed at a custom path.

Run `deno audit --frozen` to check the locked dependencies against the npm advisory registry.

## Installed runtime

Run this command with Codices running.

```sh
deno task test:runtime
```

This reads the installed runtime's model catalog, saved chats, and archived chat list. If history
exists, it reads one transcript without resuming the chat or printing its content. Use the same
`CODICES_HOST` and `CODICES_PORT` as the running server if you changed the defaults.

Add `--billing` to check account token history and the credit ledger. Use `--billing --usd` if you
also expect the runtime to supply a native USD conversion quote. These checks make no model
requests.

The remaining optional flags create disposable verification chats and archive them when finished.

| Flag            | Check                                                         |
| --------------- | ------------------------------------------------------------- |
| `--profiles`    | Create and reopen empty chats with independent settings       |
| `--permissions` | Create chats and verify approval mode changes                 |
| `--inference`   | Send tiny prompts in two read-only chats and verify streaming |
| `--steering`    | Steer a tiny prompt in a single read-only chat                |

`--inference` and `--steering` use the signed-in Codex account and may incur usage.

## Runtime compatibility

Codices discovers model and reasoning options from the installed Codex runtime. Account access and
workspace policies still apply. Billing availability varies by account. Another Codex client's live
controls, including approvals, stay with that client.
