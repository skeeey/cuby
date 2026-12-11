# Cuby app packages — developer guide

An app package is a self-contained vertical integration: an MCP server plus an
optional MCP Apps UI. Cuby discovers it, starts its server, registers its tools
with the agent, and renders tool results that point at a `ui://` resource in a
sandboxed iframe.

This guide covers the v1 host contract and the workflow for building, running,
and packaging an app. The full design is in
`docs/superpowers/specs/2026-11-21-cuby-app-packages-design.md`; the working
reference is `apps/example-notes`, and `apps/fixture` is the minimal test double
the host's tests run.

> **v1 scope:** build-time/bundled and `CUBY_DEV_APPS` apps only. Runtime
> installation, signatures, a full UI kit, skills/entry points, and OS-level
> server sandboxing are not part of v1.

## Apps in this repository

Two app packages ship in the repo, and they have different jobs:

| Directory | Job |
|---|---|
| `apps/example-notes` | Complete, dependency-free walkthrough of the contract. Copy it to start a new app. |
| `apps/fixture` | Minimal test double for the host's automated tests. Do not copy it. |

[`apps/example-notes`](../../apps/example-notes/README.md) is one readable
package that shows the whole contract:

- `app.json` with a home entry point, UI resource, tool allowlist, chat copy, and
  build selection;
- a hand-written stdio MCP server (`server.mjs`) with `list_notes` /
  `add_note` / `delete_note` and no npm dependencies;
- a single-file full-page UI that reads host theme tokens, calls tools through
  the bridge, and uses `ui/open-chat` to open the host AI panel;
- a README that explains how to run it, how each file works, and how to
  configure/build it.

`apps/fixture` exists for conformance checks, not as a starting point: it is the
app the host tests start (`App/memmy-agent/tests/apps/fixture-app.test.ts` and
`app-host.test.ts`). It deliberately covers what the notes example does not —
`scope: "session"`, two `ui.resources` entries, a `hello` / `echo` tool pair, and
a server built on `@modelcontextprotocol/sdk`. Keep it minimal and keep its ids
(`fixture`, `mcp_fixture_hello`, `ui://fixture/hello`) stable; a new capability
belongs in `example-notes`.

Both run from source in dev mode:

```sh
CUBY_DEV_APPS="$PWD/apps/example-notes" npm run dev:desktop
CUBY_DEV_APPS="$PWD/apps/fixture" npm run dev:desktop
```

## Quickstart

Start from the notes example:

```sh
cp -R apps/example-notes apps/my-app
```

1. Edit `apps/my-app/app.json`: change `id` to `my-app`, `name`, the UI resource
   URI (for example `ui://my-app/home`), the `entryPoints` and `chat` copy, and
   the `capabilities.appToolCalls` list.
2. Edit `apps/my-app/server.mjs`: rename the tools if you like and keep every
   `_meta.ui.resourceUri` in sync with `ui.resources[]`.
3. Edit `apps/my-app/ui/index.html`: render your own data and point the controls
   at your tools.
4. Delete `apps/my-app/README.md` (it documents the example) and drop it from
   `build.include`.
5. Run Cuby in dev mode with the app source root:

```sh
CUBY_DEV_APPS="$PWD/apps/my-app" npm run dev:desktop
```

6. In a chat, ask the model to call `mcp_my_app_list_notes`. The Cuby-framed app
   view should appear and stay visible after the activity cluster collapses.

`CUBY_DEV_APPS` accepts a comma-separated list of app directories. Dev entries
override bundled/user apps with the same `id`; this is the fastest edit loop.
Paths are resolved from the agent process's working directory (normally
`App/shell/desktop` when launched with `npm run dev:desktop`), so pass absolute
paths; the examples use `$PWD/apps/...` from the repository root. A bare
relative path such as `apps/my-app` will not be found.

## How it works

```text
model
  │  tools/call mcp_<app>_<tool>
  ▼
Cuby agent ── MCP stdio ──▶ app server
  │                           │
  │  tool result with         │
  │  _meta.ui.resourceUri     │
  ▼                           │
AppManager / AppViewStore     │
  │  tool-event.app           │
  ▼                           │
renderer AppViewHost ── resources/read ──▶ app server
  │
  ├─ inject CSP into the HTML
  ├─ sandboxed iframe (allow-scripts)
  └─ AppViewBridge ◀── postMessage JSON-RPC ──▶ app UI
         │
         ├─ tools/call / resources/read ──▶ agent ──▶ app server
         ├─ ui/message ──▶ chat (provenance + rate limit)
         └─ ui/open-link / ui/download-file (capability-gated)
```

The agent owns the MCP session. The renderer only owns the iframe and the
host-side MCP Apps protocol; it forwards real MCP operations through the
`app_bridge` WebSocket control.

## Directory layout

```text
apps/<id>/
  app.json          # manifest (required)
  server/           # MCP server sources (or server.mjs at the root)
  ui/               # UI source or build output
  runtime/          # bundled Python/Node runtime (optional)
  assets/           # icons and static assets (optional)
  tests/            # app-owned tests (optional)
```

Cuby discovers apps from:

- `CUBY_BUNDLED_APPS_DIR` (packaged `resources/apps`, read via `registry.json`)
- `CUBY_USER_APPS_DIR` (default `~/.cuby/apps`)
- `CUBY_DEV_APPS` (comma-separated local app directories, highest precedence)

The directory name must match `app.json.id`; the build rejects a mismatch.

## Manifest

### Minimal `app.json`

```json
{
  "schemaVersion": 1,
  "id": "my-app",
  "name": "My App",
  "version": "0.1.0",
  "engines": { "cuby": ">=2.0.0" },
  "server": {
    "scope": "session",
    "transport": "stdio",
    "command": "node",
    "args": ["server.mjs"],
    "cwd": "${APP_ROOT}"
  },
  "ui": {
    "resources": [
      { "uri": "ui://my-app/hello", "entry": "ui/index.html" }
    ],
    "defaultResourceUri": "ui://my-app/hello",
    "prefersBorder": true,
    "csp": {}
  },
  "capabilities": {
    "appToolCalls": ["hello"],
    "appMessages": "allow",
    "workspace": "none"
  }
}
```

### Field reference

| Field | Required | Meaning |
|---|---|---|
| `schemaVersion` | yes | `1` for this host contract |
| `id` | yes | stable, unique, `[a-z0-9-]+`; must equal the directory name |
| `name` | yes | human-readable name |
| `version` | yes | semver of the app package |
| `description` | no | short description |
| `chat` | no | copy for the app chat panel's empty state: `intro` (≤ 200 chars) and `starters` (1–4 items, ≤ 80 chars each). People only — see "App chat copy" below. |
| `engines.cuby` | yes | semver range; unsatisfied apps are disabled with an error |
| `access.organizations` | no | who may see the app: omitted or `["*"]` = any signed-in user; names = only those organizations. See "Visibility by organization" below. |
| `server.scope` | no | `"global"` (default) or `"session"` (one process per chat) |
| `server.transport` | yes | `"stdio"` in v1 (`"streamableHttp"` is reserved) |
| `server.command` | yes | string or `{ "<platform>-<arch>": "..." }` |
| `server.args` / `cwd` / `env` | no | strings supporting placeholders |
| `server.toolTimeout` | no | seconds; used for tool calls and the app bridge |
| `server.enabledTools` | no | model-side allowlist; default `["*"]` |
| `credentials[]` | no | `{ key, label, type: "secret"|"json", required?, schema? }`; v1 injects values from the host environment |
| `ui.resources[]` | no | `{ uri: "ui://...", entry: "..." }`; required when a tool renders UI |
| `ui.defaultResourceUri` | no | default resource; must be declared in `resources[]` |
| `ui.displayModes` | no | `inline` / `fullscreen` / `pip`; v1 negotiates inline/fullscreen |
| `ui.prefersBorder` | no | request host border/background; default `true` |
| `ui.csp` | no | `connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains` |
| `entryPoints[]` | no | declared entries; v1 uses the first `surface: "home"` entry (tool + static arguments) for the sidebar. Without one, the sidebar opens `ui.defaultResourceUri`. |
| `capabilities.appToolCalls` | yes | app reverse-call allowlist; `[]` disables reverse calls |
| `capabilities.appMessages` | yes | `false` / `"ask"` / `"allow"`; v1 treats `"ask"` as denied |
| `capabilities.downloads` | no | allow `ui/download-file` |
| `capabilities.openLinks` | no | allow `ui/open-link` |
| `capabilities.workspace` | no | `none` / `read` / `write`; requires `scope: "session"` |
| `capabilities.modelConfig` | no | declares model protocols; not injected in v1 |
| `runtime` | no | runtime kind/version/platform paths; `bundled: true` ships the interpreter in the package |
| `setup` | no | one-time install command (dependencies, caches); runs on add/upgrade only — see "Install-time setup" |
| `build` | no | `ui.command` / `ui.output` and `include` / `exclude` |
| `licenses` | no | third-party notices; used by future packaging |
| `integrity` | no | hash algorithm; build writes `registry.json` hashes |

### Visibility by organization

```json
"access": { "organizations": ["*"] }        // default: every signed-in user
"access": { "organizations": ["yeebo"] }    // only members of yeebo
"access": { "organizations": [] }           // nobody; same as disabling
```

- Matching is by organization **name**, trimmed and case-folded. The instance's
  numeric organization id changes per deployment, so it cannot be written into a
  manifest that ships everywhere. Renaming an organization hides the app until
  the manifest is updated.
- `"*"` must be listed alone; mixing it with names is a manifest error.
- An unauthenticated caller sees only `"*"` apps. The failure mode is always
  "hidden".
- The host enforces this in three places, not in the sidebar alone: a hidden app
  is **not started**, its tools are **not registered** with the model, and
  `apps/open`, tool calls, and bridge calls are **refused**. Filtering only the
  sidebar would leave a running server and callable tools behind.
- `source: "dev"` apps bypass the check so a local checkout runs without signing in.
- Organization-scoped apps keep their data apart:
  `${APP_DATA}` becomes `<app-data>/<organization>/<app-id>`, so one
  organization never reads another's files. Wildcard apps keep `<app-data>/<app-id>`:
  they are the same app for everyone, and splitting their data would make notes
  look deleted after an account switch.
- Switching accounts or organizations stops every app and restarts the visible
  set; an app server keeps the `APP_DATA` it was started with, so it cannot be
  reused across identities.

### Placeholders

Allowed in `server.command` / `args` / `cwd` / `env`:

| Placeholder | Value |
|---|---|
| `${APP_ROOT}` | app package root |
| `${APP_DATA}` | persistent app data directory |
| `${SESSION_WORKSPACE}` | current chat workspace (session scope only) |
| `${CUBY_USER_DATA}` | Cuby user-data root |

`setup.command` / `args` / `cwd` / `env` may only use `${APP_ROOT}` and
`${CUBY_USER_DATA}` — installation happens before anyone signs in, so
`${APP_DATA}` / `${SESSION_WORKSPACE}` do not exist yet.

Unknown placeholders are rejected. `${SESSION_WORKSPACE}` requires
`server.scope: "session"` and `capabilities.workspace != "none"`. Plaintext
secrets in `server.env` are rejected; declare them in `credentials` and Cuby
injects the values from the host environment/settings.

### Install-time setup

Unzipping can lay down files but cannot install dependencies. `setup` runs
**once**, when the user adds or upgrades the app — it is not a start hook:

```json
"runtime": { "kind": "python", "version": "3.12", "bundled": true },
"setup": {
  "command": "runtime/win32-x64/python.exe",
  "args": ["-B", "-m", "pip", "install", "-r", "requirements.txt", "--no-index", "--find-links", "wheels"],
  "cwd": "${APP_ROOT}",
  "env": { "PIP_CACHE_DIR": "${APP_ROOT}/.pip-cache" },
  "timeout": 600
}
```

- Runs **after** the package is swapped into place, so absolute paths written by
  a venv or `pip --target` stay valid.
- On failure the new directory is removed, the previous version is restored, the
  registry is left untouched, and the install endpoint answers 400 with the
  stderr tail; full output goes to `$CUBY_USER_APPS_DIR/.setup-logs/<id>.log`.
- It re-runs on every install/upgrade, so it **must be idempotent** and cannot
  assume an empty directory.
- Timeout defaults to 300s, is configurable, and caps at 1800s. On expiry the
  whole process tree is killed.
- Command resolution matches `server.command`: anything with a path separator
  resolves inside `${APP_ROOT}`, a bare name is looked up on `PATH`.
- The host environment is inherited (pip/npm need proxy, certificates, `HOME`),
  then overlaid with `setup.env`, plus `APP_ROOT`.
- Do not expect credentials in `setup`: it runs before sign-in.

## Server contract

Implement a stdio MCP server that answers:

- `initialize`
- `tools/list`
- `tools/call`
- `resources/list`
- `resources/read`

Every tool that renders UI declares:

```js
_meta: { ui: { resourceUri: "ui://my-app/hello" } }
```

The URI must appear in `ui.resources[]`. `resources/read` for that URI must
return `text/html;profile=mcp-app` HTML.

A minimal server skeleton:

```js
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "my-app", version: "0.1.0" },
  { capabilities: { tools: {}, resources: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "hello",
    description: "Say hello",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
    },
    _meta: { ui: { resourceUri: "ui://my-app/hello" } },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => ({
  content: [{ type: "text", text: `Hello, ${request.params.arguments?.name ?? "world"}` }],
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [{
    uri: "ui://my-app/hello",
    mimeType: "text/html;profile=mcp-app",
  }],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => ({
  contents: [{
    uri: request.params.uri,
    mimeType: "text/html;profile=mcp-app",
    text: "<html>...</html>",
  }],
}));

await server.connect(new StdioServerTransport());
```

The server must write only JSON-RPC to stdout; send logs and diagnostics to
stderr. A server that pollutes stdout will fail discovery with a protocol
pollution hint.

Tool errors should return `{ isError: true, content: [...] }`; the host does not
render an app view for `isError` results.

## UI contract

The UI is self-contained HTML loaded into an iframe with
`sandbox="allow-scripts"` and no `allow-same-origin`. It must not import Cuby
React components or Cuby contracts. It speaks the standard MCP Apps protocol
(`2026-01-26`) over `postMessage`.

### Handshake

```text
App  -> Host: ui/initialize { protocolVersion, appCapabilities, appInfo }
Host -> App:  result { protocolVersion, hostInfo, hostCapabilities, hostContext }
App  -> Host: ui/notifications/initialized
Host -> App:  ui/notifications/tool-input { arguments }
Host -> App:  ui/notifications/tool-result { content, structuredContent? }
```

The host also sends `ui/notifications/host-context-changed` when theme,
display mode, or size changes. The app can send
`ui/notifications/size-changed` and `ui/notifications/request-teardown`.

`hostCapabilities` lists only what this view can actually use: `openLinks` and
`downloadFile` appear when the host wired those handlers, `chatPanel` only for
full-page apps that declared `appMessages: "allow"`, and `serverTools` /
`serverResources` are always present. Treat a missing key as "not available"
and degrade instead of calling it.

### Results produced outside the frame

The `tool-input` / `tool-result` pair is not a one-shot handshake. When the app is
open as a full page with its Cuby chat panel open, a tool call the agent makes in
that chat is delivered to the mounted view the same way: `tool-input` with the
arguments, then `tool-result` with the call result. The chat records that call as
a trace line instead of a card, because the page is already showing the data.

So a `tool-result` the app did not request means "your state changed". Apply it
if it carries your data; otherwise re-read your own state (for example call your
own list tool). Apps that ignore the extra result keep working — they just do not
reflect agent edits until the next reload. Routing stops when the panel closes,
so results from any other conversation still arrive as cards.

### Host methods

| Method | Behavior |
|---|---|
| `ui/initialize` | returns host capabilities and context |
| `tools/call` | forwarded to this app's MCP server; restricted to `appToolCalls` |
| `resources/read` | forwarded to this app's MCP server |
| `ui/message` | enters the chat when `appMessages: "allow"`; rate limited (10/min/view) |
| `ui/open-chat` | Cuby extension, full-page apps only: opens the host AI chat panel when `appMessages: "allow"`; an optional `message` is sent as an app message and an optional `context` object is attached to it (see "Telling the agent what is on screen"). Omit `message` when the control only opens the panel — with one, the host sends it on the user's behalf and it appears as their own turn. Check `hostCapabilities.chatPanel` first. The app does not receive the assistant reply. |
| `ui/open-link` | requires `capabilities.openLinks`; asks for confirmation |
| `ui/download-file` | requires `capabilities.downloads`; native save dialog |
| `ui/request-display-mode` | `inline` / `fullscreen` |
| `ui/update-model-context` | stores the app's view snapshot and sends it with the next panel message (≤ 2 KB, JSON only) |

### Telling the agent what is on screen

Every message the panel sends carries `{ appId, name, viewId }` and, when the app
reported one, a `view` snapshot. That snapshot is what makes "rename this one"
work: without it the model only has the transcript and has to guess which note
the user meant.

Two ways to supply it:

- `ui/update-model-context` with a JSON object — kept until the next panel
  message, then dropped. Call it when the selection, filter, or open record
  changes. Both `{ context: {...} }` and a bare object are accepted.
- `ui/open-chat { message, context }` — attaches a snapshot to that one request
  without changing what later messages report.

Constraints: JSON only (functions, `undefined` and cycles are stripped by a round
trip), at most 2 KB serialized. Past that the host compacts the snapshot instead
of dropping it — long lists keep their first few entries and long strings are
clipped, with keys preserved, and the model is told the snapshot was shortened.
Either way, send ids and labels, not the whole record set.

Keep `message` and `context` separate. `message` is the sentence the user would
have typed, so it should carry intent only ("suggest a short title for this
list"), never a copy of the data — the same list is already in `context`, and a
copy inside the message goes stale the moment the list changes.

The host turns it into one extra line in the model's per-turn context, beside the
existing "active app" line. It is scoped to that turn and is not replayed into
later ones, so send it again when the user moves around.

### App chat copy

A panel with no history shows one sentence and, optionally, a few starters. Both
come from the manifest:

```json
{
  "chat": {
    "intro": "A tiny notes app. Ask Cuby to jot something down, tidy the list, or summarize it.",
    "starters": [
      "Create a note for my today's meeting",
      "Summarize these notes",
      "Find duplicate notes"
    ]
  }
}
```

- `intro` is the empty state. Without it the panel falls back to `description`,
  then to the host's generic line.
- `starters` render as rows under it. Clicking one **fills the composer** and
  focuses it; the user still presses send. Starters are templates — people often
  tweak a word before sending — and keeping the send theirs means the transcript
  never contains a sentence they did not write.
- No translation is applied: write the copy in the language your UI uses.

These strings are for people. They are not injected into the model's context —
the agent learns about an app through its tools, its view snapshot, and (for
MCP-native description) the server's `initialize` instructions. That last path is
not wired yet: the host discards the `initialize` result today, so the model still
only sees tool names and descriptions. Manifest text reaching the prompt would be
a second door into the agent that bypasses tools.

### Host context

The host context includes `theme`, `styles.variables` (mapped from Cuby design
tokens), `displayMode`, `availableDisplayModes`, `containerDimensions`,
`locale`, `timeZone`, `platform: "desktop"`, `deviceCapabilities`, and
`safeAreaInsets`. Apply `styles.variables` to your document root; do not hardcode
Cuby colors.

`safeAreaInsets` is **reserved and always reports `0` on every edge** in v1. The
host reserves the top strip of the window for itself — the Windows caption
buttons, the macOS traffic lights, and the drag region — and starts the app frame
below it, so no part of your frame is covered and there is nothing for you to
avoid. Do not add title-bar padding of your own.

`containerDimensions` describes the frame the app actually gets, not the window:
it shrinks when the host docks the AI chat panel beside the app, and it is
re-published through `host-context-changed` when that frame is resized. Lay out
against it instead of assuming the full window.

### CSP and network

The host injects a default-deny CSP into the HTML:

```text
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
img-src data:; base-uri 'none'; object-src 'none'; form-action 'none'
```

Only `ui.csp.connectDomains`, `resourceDomains`, `frameDomains`, and
`baseUriDomains` add allowed origins. A UI that needs a network call must
declare the origin in the manifest.

### Display modes and size

`ui/request-display-mode` supports `inline` and `fullscreen` in v1. The host
sends `host-context-changed` with the new `displayMode`. The app can report its
height with `ui/notifications/size-changed`; the host applies it to the iframe.

`containerDimensions` is `{ width, maxHeight }` in pixels. Inline it is the fixed
chat budget, `800 × 640`. In fullscreen it is the frame's measured width and the
height left below it in the window, and the host sends `host-context-changed`
again when the window is resized. A full-page app page reports `{ width, height }`
instead — the page frame's own measured box, which already excludes the title-bar
strip and the docked chat panel.

### Large results

Tool results larger than 256 KiB, or containing images, are externalized under
`${APP_DATA}/views/<viewId>/`. The transcript stores `resultRef`; when the view
mounts, the host calls `view/result` to restore the full payload before sending
`tool-result`. Apps should handle both inline and restored results.

## Development and testing

Iterate on the app you copied:

```sh
CUBY_DEV_APPS="$PWD/apps/my-app" npm run dev:desktop
```

Manual checklist for a new app:

- the tool is registered as `mcp_<app>_<tool>` and visible to the model;
- the app view renders and stays visible after the activity cluster collapses;
- the iframe can call an allowlisted tool through the bridge;
- `ui/message` appears as a user message with the app id;
- `ui/open-link` asks for confirmation and `ui/download-file` opens the save
  dialog when the capabilities are declared;
- toggling Cuby light/dark sends a new host context and the UI updates;
- an oversized result still restores after a refresh.

Useful commands:

```sh
npm run apps:list
npm run apps:build
npm run test:apps            # manifest validation + staging
npm --prefix App/memmy-agent test -- tests/apps   # host-side app tests, runs apps/fixture
```

## Build selection and staging

Select apps in `cuby.apps.json`:

```json
{ "schemaVersion": 1, "apps": ["example-notes"] }
```

Or select on the command line / environment:

```sh
CUBY_APPS=example-notes npm run apps:build
node scripts/apps/build-apps.mjs --apps example-notes --out dist/apps
npm run apps:list
```

Selection precedence is CLI `--apps` > `CUBY_APPS` > `cuby.apps.json`. `*`
selects all discovered apps; an explicitly empty `CUBY_APPS` selects none.

The build:

- validates each manifest;
- checks the directory name matches `manifest.id`;
- checks every `ui.resources[].entry` exists;
- checks `server.command` has an entry for the current
  `process.platform-process.arch`;
- runs `build.ui.command` when declared and checks `build.ui.output`;
- stages `dist/apps/<id>/` with `app.json`, server/UI/assets, and a
  `registry.json` containing versions and SHA-256 hashes;
- skips apps that cannot run on the current platform; set
  `CUBY_APPS_STRICT=1` to fail instead.

### Shipping a zip package

Users can also install a zip straight from the sidebar `+` button, without
touching `cuby.apps.json`. The full packing, trimming, self-check, and
troubleshooting flow lives in [Packaging and shipping](./app-packaging-guide.md);
the list below is just what the installer accepts. When packing:

- Put `app.json` at the archive root, or inside a single top-level folder (what
  `zip -r app.zip my-app/` produces). Both shapes are accepted.
- Limits: 256 MB zip, 1 GB unpacked, 20,000 files. A package bundling embedded
  Python with pandas/scipy lands around 10k–15k files and 600 MB, which fits.
- Unix modes are preserved. A shipped `bin/python3` needs its executable bit —
  `chmod +x` before zipping, or use `zip -y` — otherwise it fails with `EACCES`
  on macOS/Linux (Windows ignores the bits, so a local test will not catch it).
- Relative symlinks inside the package are allowed, e.g.
  `libpython3.12.so.1 -> libpython3.12.so.1.0.0`. Each one is resolved at install
  time: absolute targets, `../` escapes, and chains like `a -> b -> /etc` are
  rejected. On Windows a directory link degrades to a junction (no developer mode
  needed), while a file link needs developer mode or admin rights and fails
  loudly rather than silently becoming a directory.
- Junk entries such as `.DS_Store` and `__MACOSX/` are ignored.
- When `runtime.version` is declared, install actually runs the interpreter
  (`--version`) and compares: a mismatch, or an interpreter that cannot answer,
  is a 400 instead of a red dot afterwards. Probing applies to `kind: "python"`
  and `"node"`; `"binary"` is treated as opaque and skipped.

## Security rules

- The app server is trusted build-time code in v1. Do not install third-party
  app packages without an OS sandbox.
- The UI iframe is sandboxed with scripts only; no same-origin access.
- Network access is denied by default through the injected CSP; only `ui.csp`
  domains are allowed.
- Reverse tool calls are allowlisted per app; cross-app calls are not possible.
- `ui/message` requires `"allow"`, is rate limited, and is marked as
  app-originated in the transcript.
- `ui/download-file` and `ui/open-link` require the matching capability;
  downloads are size limited and saved through the native dialog.
- Do not put keys in `app.json`, `server.args`, or UI code. Declare
  `credentials`; the host injects the values.

## Troubleshooting

| Symptom | Check |
|---|---|
| `Invalid app manifest` | strict fields, unknown placeholders, duplicate `ui.resources` URIs, plaintext secrets, `SESSION_WORKSPACE` without session scope |
| App tools missing | `server.command` platform entry, `cwd`, executable path, server stdout pollution, credentials; check agent logs for `[apps]` |
| `app 宿主不可用` / App host unavailable | the chat has no live WebSocket connection or the agent does not expose `app_bridge` |
| Blank iframe | `resources/read` returns `text/html;profile=mcp-app`; `ui/initialize` handshake; CSP blocks a network request |
| `ui/message` rejected | `appMessages` is not `"allow"`, empty content, or the 10/min limit was hit |
| `chat panel is not allowed` | the app called `ui/open-chat` / `ui/message` in a page without `capabilities.appMessages: "allow"` |
| `chat panel is unavailable` | the view was not rendered as a full page; only `layout: "page"` gets the panel, and inline views must use `ui/message`'s normal chat path |
| `ui/open-link` / download rejected | declare `capabilities.openLinks` / `capabilities.downloads` |
| Oversized result not visible | check `${APP_DATA}/views/<viewId>/result.json`; the host restores it via `view/result` |
| Session state split across chats | use `scope: "session"`; do not share state in a `global` server |
| App state is `failed` with only "exited right after start" | read `<userData>/logs/apps/<id>.log`; the status shows the last 4 KB of the app's own stderr |
| Install refused with a version mismatch | the interpreter disagrees with `runtime.version`; check `python -V` / `node -v`, or fix the manifest |

A startup failure is reported twice: the app status carries the tail of the
app's own stderr plus the log path, and the agent log gets
`[apps] <id> failed to start`. Logs live in `<userData>/logs/apps/<id>.log`
(default `~/.cuby/logs/apps/`), rotate to `.log.1` past 2 MB, and keep one
generation.

## Versioning and compatibility

- `schemaVersion` is the manifest structure version (`1`).
- `engines.cuby` gates the app against the Cuby version; unsatisfied apps are
  disabled with a reason.
- The MCP Apps protocol version is `2026-01-26`.
- `registry.json` carries `schemaVersion` and `hostApiVersion`; these fields are
  reserved for compatibility checks, but v1 does not yet reject incompatible
  registries or re-verify stored hashes.
- The UI should use `styles.variables` and host context rather than Cuby private
  CSS or React internals.

## App pages and AI chat

An app with `ui.resources` appears in the desktop's left sidebar. Clicking it
runs the first `surface: "home"` entry point (or opens `ui.defaultResourceUri`)
and renders the app as a **standalone full page**. The host positions the app
frame, including the strip the platform's window chrome occupies, so an app can
paint edge to edge without colliding with native controls. This path does not
start a model turn, does not create a visible chat, and does not write a chat
transcript. The page uses a hidden bridge chat internally for
`tools/call` / `resources/read`; the app does not see that chat.

```json
"entryPoints": [
  {
    "surface": "home",
    "title": "My App",
    "action": { "kind": "tool", "tool": "list_notes", "arguments": {} }
  }
]
```

`ui/open-chat` is a Cuby host extension for the page's "AI chat" affordance.
When the app declares `capabilities.appMessages: "allow"`, the app can call
`ui/open-chat` (optionally with `{ message }`) to open the host's chat panel.
`ui/message` in a full-page app also opens the panel and sends the message.

The panel itself is host UI, not app UI: the app cannot style it, size it, or
read from it. It docks to the right of the app frame, so `containerDimensions`
narrows while it is open. It is user-resizable between 260 and 900 CSS pixels
(default 420) and remembers that width across restarts. None of this reaches into
the app's own document.

Availability is not universal, so probe rather than assume:

- **Full-page apps only.** A UI rendered inline in a chat has no panel, and
  `hostCapabilities.chatPanel` is absent there.
- **`appMessages: "allow"` is also required.** `ui/initialize` advertises
  `chatPanel` only when the app can actually use it; otherwise a probe would
  report a capability that throws on use.

Calling `ui/open-chat` (or `ui/message` in a page) without those conditions fails
with `chat panel is not allowed` (missing `appMessages: "allow"`) or
`chat panel is unavailable` (no panel in this layout).

The panel conversation is a normal chat with app provenance:

- The host creates a visible chat only when the panel opens; app messages are
  marked with provenance and rate limited. The app does not receive the
  assistant's reply, and v1 has no `chat/send` or `chat/subscribe` API.
- That chat appears in the sidebar's recent list, labelled with the app's name
  and an app badge, and it survives leaving the app page. Clicking the row opens
  the chat like any other task. The row's "Open in app" action returns to the app
  page with the same chat restored in the panel, history included, so a
  conversation that started in the app can be resumed there later. If the app
  page fails to open, the action can be retried without losing the chat.

The host also remembers, per app, the last chat that app page actually talked
in, so reopening the app from the sidebar resumes that conversation instead of
starting an empty one. Opening the page from a chat card is a borrowed view and
does not move that pointer until someone sends a message there.

While that panel is open, the conversation owns the page. A tool result produced
in it updates the mounted app instead of adding a card to the transcript — the
mechanism is in "Results produced outside the frame" above. Closing the panel
returns results to the card path. Design rationale and the remaining gaps are in
`docs/superpowers/specs/2026-11-29-cuby-app-chat-binding-design.md`.

## Not in v1

- Runtime installation, signing, and updates
- OS-level sandboxing of app servers
- Settings entry points, app skills, and a shared UI kit

  `skills[]` is in the manifest schema but is a **silent no-op** in v1: the host's
  skill loader only scans the workspace and builtin roots, so a `SKILL.md` shipped
  inside an app package is never discovered. The field is kept for compatibility,
  not as a working feature — an app teaches the agent how to use it through its
  tool descriptions and (once wired) `initialize` instructions.
- An app-driven chat API (`chat/send` / `chat/subscribe`)
- Manifest `dev` overrides (use `CUBY_DEV_APPS`)
- A visible app-status panel
- Python/Node runtime bundling inside app packages
- electron-builder packaging of `dist/apps`
- The FinanceBuddy migration

## Reference

- Full design: `docs/superpowers/specs/2026-11-21-cuby-app-packages-design.md`
- Runnable code: `apps/example-notes` (walkthrough) and `apps/fixture` (test
  fixture used by `App/memmy-agent/tests/apps/`)
- Build script: `scripts/apps/build-apps.mjs`
- MCP Apps spec: `2026-01-26` (SEP-1865)
