# Local deployment

Codices runs beside your Codex installation. Its server needs access to your local folders and Codex
history, so deployment is a local service rather than a remote website.

Run it on a trusted single-user machine. Loopback restricts network access, and each user or process
that can connect locally can use your Codex account through the app. Keep the port local and use the
SSH forwarding instructions below for remote access.

## Requirements

- Deno 2.8 or later.
- A current Codex installation, already signed in (`codex login` if necessary).
- macOS or Linux for the optional per-user service installer.

The server discovers `codex` on `PATH` and can use the executable bundled with the VS Code Codex
extension. Set `CODEX_BIN` to an absolute executable path to choose a particular installation.
Codices never copies your Codex credentials.

## Run once

```sh
deno task build
deno task start
```

Open <http://127.0.0.1:4310>. Keep the process running while using the console.

For development, `deno task dev` starts the backend on port 4310 and the Vite UI on
<http://127.0.0.1:4311>. The proxy follows `CODICES_HOST` and `CODICES_PORT` if set. Both processes
stop together when you press Ctrl-C. Keep private state and `CODEX_HOME` outside frontend source and
asset directories, including `src/client`, `src/shared`, `public`, and `dist`.

## Install a persistent local service

Build first, then install:

```sh
deno task build
deno task service:install
```

This installs a service for your current user and starts it immediately. On macOS, launchd starts it
at login. On Linux, systemd starts it with the user session. There is no privileged system service
or change to Codex authentication.

Run `deno run -A scripts/service.ts install --dry-run` to inspect the generated configuration
without writing or starting a service. The installer records absolute paths to this checkout and
Deno. Codex is discovered at each service start, so editor extension updates can replace its
executable. An explicitly supplied `CODEX_BIN` is preserved as an absolute path; reinstall if that
chosen executable moves. Keep the checkout in place and reinstall after moving it. To migrate an
older service that pinned an automatically discovered executable, rerun the installer with
`CODEX_BIN` unset.

To update a service after changing source or environment settings:

```sh
deno task verify
deno task build
deno task service:install
```

To stop and remove it:

```sh
deno task service:uninstall
```

Uninstalling preserves all Codex chat history and Codices preferences.

## Configuration

| Variable           | Default                         | Purpose                                                                  |
| ------------------ | ------------------------------- | ------------------------------------------------------------------------ |
| `CODEX_BIN`        | Discovered installed executable | Select the local Codex executable.                                       |
| `CODEX_HOME`       | Codex default (`~/.codex`)      | Select an existing Codex profile/history directory.                      |
| `CODICES_PORT`     | `4310`                          | Local HTTP port.                                                         |
| `CODICES_HOST`     | `127.0.0.1`                     | Loopback listening address. The installer always uses loopback.          |
| `CODICES_DATA_DIR` | `.data` in the checkout         | Codices settings and recorded credit usage; separate from Codex history. |

Set variables before installing the service; only the listed application variables and executable
search path are recorded. No OAuth tokens or model API keys are written into the service definition.

## Logs and service management

macOS:

```sh
launchctl print gui/$(id -u)/io.codices.local
tail -f ~/Library/Logs/Codices/codices.error.log
```

Linux:

```sh
systemctl --user status codices.service
journalctl --user -u codices.service -f
```

The macOS service definition is `~/Library/LaunchAgents/io.codices.local.plist`. The Linux
definition is `~/.config/systemd/user/codices.service`.

## Verification

```sh
deno task verify
deno task test:browser
```

The browser smoke test uses a temporary Chrome profile and a local fixture server to exercise the UI
with fictional chats. `deno task test:runtime` checks model discovery and saved history against a
running Codices server without sending model requests.

## Access through an SSH tunnel

Keep the app bound to loopback on the machine that owns the workspaces. From your other computer:

```sh
ssh -N -L 127.0.0.1:4310:127.0.0.1:4310 your-host
```

Then open `http://127.0.0.1:4310` on that computer. SSH supplies authentication and transport
encryption. Local processes on either machine can still connect to the loopback port on that
machine.

See [verification](VERIFICATION.md) for runtime check options.
