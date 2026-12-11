# Cuby app packages — packaging and shipping

This guide is about **putting an app that already runs into a single zip** so someone else can install it from the
sidebar `+`. For the app's code layout, manifest fields, and the server / UI contracts, see the
[developer guide](./app-dev-guide.md); this page only covers packaging.

## Two distribution paths

| | In-repo app | Zip package |
|---|---|---|
| Entry point | `cuby.apps.json` + `npm run apps:build` | Sidebar `+` upload |
| Installed by | Cuby at build time | The user |
| Platform | Build machine's `platform-arch` | Install machine's `platform-arch` |
| Good for | First-party apps shipped with Cuby | Internal distribution, third-party apps, one-off testing |

Both paths end up in the same place: `$CUBY_USER_APPS_DIR/<id>/`, defaulting to `~/.cuby/apps/<id>`.
The `dist/apps/<id>/` folder that `apps:build` produces **is** a valid package root — zip it as-is, no reshaping needed.

## Package shape

The installer looks for exactly one thing: **where `app.json` is**.

```
# OK: manifest at the archive root
my-app.zip
├── app.json
├── server.mjs
├── requirements.txt
└── ui/index.html

# OK: a single top-level folder (what `zip -r my-app.zip my-app/` gives you)
my-app.zip
└── my-app/
    ├── app.json
    └── ...

# Rejected: manifest nested two levels deep
my-app.zip
└── src/
    └── my-app/app.json

# Rejected: several top-level entries, only one of which has the manifest
my-app.zip
├── app/app.json
└── docs/README.md
```

The rule lives in `detectPackageRoot()`: if `app.json` is at the root, the root is the package root; otherwise **every**
entry must collapse into one top-level directory that holds `app.json`. If unzipping the archive surfaces `app.json`
straight away, the shape is right.

## Pre-flight checklist

| Check | Why |
|---|---|
| `app.json` is strict JSON — no comments, no trailing commas | A parse failure is a 400 whose message is only "not valid JSON" |
| `id` is what you expect and `version` was bumped | Reinstalling the same `id` **replaces the whole directory**; a stale version confuses users |
| Every `ui.resources[].entry` file is in the package | Checked at install time; missing files fail with "app is missing UI entry" |
| `server.command` covers the target platform (`win32-x64`, `darwin-arm64`, …) | A bare string applies everywhere; an object missing the current platform is rejected |
| Placeholders in `server.args` / `cwd` come from the allowed set | `${APP_ROOT}` / `${APP_DATA}` / `${SESSION_WORKSPACE}` / `${CUBY_USER_DATA}` |
| No secrets in `app.json` / `server.env` / `setup.env` | Plaintext secrets fail manifest validation; declare `credentials` instead |
| No `node_modules/.cache`, `__pycache__`, `.git`, etc. | They burn the file budget and slow the unpack down |
| No absolute paths, `..`, or backslash paths inside the archive | `assertSafeZipName()` rejects them one by one |

Installer-side limits:

| Item | Limit | Notes |
|---|---|---|
| Zip file | 256 MB | HTTP upload layer, `MAX_APP_PACKAGE_BODY_BYTES`; a local `installAppPackage()` call allows 1 GB |
| Unpacked | 1 GB | Summed per file; over the limit is a hard reject |
| File count | 20,000 | Directory entries, `.DS_Store`, `Thumbs.db`, and `__MACOSX/` don't count |

A package bundling embedded Python with pandas/scipy typically lands around 10k–15k files and 600 MB: inside the
limits, but not by much. Add torch on top and you hit 1 GB or 20k files first — ship a system runtime plus a `setup`
install instead.

## Making the zip

macOS / Linux (recommended — preserves modes and symlinks):

```sh
# 1. Build first (only needed when the app has a UI build step)
npm run apps:build -- --apps example-notes

# 2. Zip the contents from inside the package root (app.json lands at the zip root)
cd dist/apps/example-notes
zip -ry ../example-notes-0.1.0.zip *

# 3. Or zip the whole folder from its parent (single top-level folder shape)
cd dist/apps
zip -ry example-notes-0.1.0.zip example-notes
```

The shell expands `*` into entry names like `app.json`, `server.mjs`, `ui` — no `./` prefix. It does **not** include
dotfiles; list them explicitly if you need them. Avoid `zip -ry ../x.zip .`: `zip` stores dot-relative entries as
`./app.json`, which the installer rejects as a path containing `.`.

`-y` makes zip store symlinks **as links** instead of following them and duplicating the target's contents — for a
bundled-Python package that difference is hundreds of MB, and the semantics would be wrong anyway. `-r` is recursive.
Don't add `-X` either: it drops the extra attributes.

Windows PowerShell can only produce packages with **no bundled runtime and no symlinks**:

```powershell
Compress-Archive -Path .\example-notes\* -DestinationPath example-notes.zip -Force
```

`Compress-Archive` **writes no Unix modes and does not preserve symlinks**. Installing that zip on Windows is fine
(Windows ignores the bits), but the moment it lands on macOS / Linux a `bin/python3` without the executable bit fails
with `EACCES`, and links have become regular files. To produce a cross-platform package, zip it on macOS / Linux (or
WSL).

## Modes and symlinks

Packages that ship an interpreter or their own `.so` files have to get these two things right:

```sh
# Set the executable bit before zipping
chmod +x runtime/bin/python3

# Verify afterwards: links show lrwxrwxrwx, executables show an x
zipinfo -l example-notes.zip | grep -E '^l|python3'
```

The installer restores modes from each entry's `unixPermissions` (non-Windows only) and detects symlinks with
`(mode & 0o170000) === 0o120000`. The archiver therefore has to write those fields — `zip -ry` does.

Symlink rules:

- **Relative** targets only, and they must resolve inside the app directory. Absolute targets, `../` escapes, and
  chains like `a -> b -> /etc` are rejected during unpack.
- Links are created **after** every file is written and the directory has been moved to its final location. That keeps
  absolute paths written by `pip --target` / venv correct, and stops `a -> b` from turning into "write through the link
  into its target".
- On Windows a directory link degrades to a junction (no developer mode needed), while a **file** link needs developer
  mode or admin rights. If it can't be created the install fails loudly rather than silently producing a same-named
  directory (which would surface later as `ENOENT` on read — much harder to diagnose).

A typical multi-version layout:

```
runtime/
├── current -> versions/v1        # directory link: a junction on Windows
└── versions/v1/bin/python3
```

## Bundled runtimes

```json
"runtime": { "kind": "python", "version": "3.12", "bundled": true },
"server": {
  "command": "runtime/current/bin/python3",
  "args": ["-B", "-m", "app.server"],
  "cwd": "${APP_ROOT}"
}
```

- `bundled: true` with a **bare** command (`python`, `node`) is a manifest error: if you declare a bundled runtime, you
  must give a path inside the package.
- A `command` containing a path separator resolves to `${APP_ROOT}` and is rejected if it escapes; only bare commands
  are looked up on `PATH`.
- When `runtime.version` is declared, install actually runs `--version` and compares: a mismatch, or an interpreter
  that cannot answer, is a 400. Probing covers `kind: "python"` / `"node"`; `"binary"` is treated as opaque and skipped.
  If your `server.command` isn't the interpreter itself (say `bin/myserver`), leave `runtime.version` out — the probe
  would fail every time.
- With a **system** runtime (`runtime.kind` present but `bundled` not `true`), the user's machine needs
  `CUBY_ALLOW_SYSTEM_RUNTIME=1`. Don't lean on that switch for end users: bundle the runtime, or document the
  prerequisite.

Trimming advice, in order of payoff:

1. Delete `__pycache__/`, `*.pyc`, `.pytest_cache/`, `.mypy_cache/`, `tests/`, `docs/`;
2. On the Node side drop `node_modules/**/{test,tests,__tests__,example,examples,docs,*.md,*.map}`;
3. Keep `*.dist-info/` ( `importlib.metadata` reads it) and keep sibling `.so` / `.dll` / `.dylib` versions together;
4. Never ship a venv — see below.

## Use `setup` instead of shipping a venv

A venv inside the zip usually doesn't work: `pyvenv.cfg` and the shebangs record **the packaging machine's** absolute
paths, which are dead on the user's machine. The install-time hook is the right tool:

```json
"runtime": { "kind": "python", "version": "3.12", "bundled": true },
"setup": {
  "command": "runtime/current/bin/python3",
  "args": ["-B", "-m", "pip", "install", "-r", "requirements.txt",
           "--no-index", "--find-links", "wheels"],
  "cwd": "${APP_ROOT}",
  "env": { "PIP_CACHE_DIR": "${APP_ROOT}/.pip-cache" },
  "timeout": 600
}
```

- It runs **after** the directory is swapped into its final location, so prefixes recorded by `pip --target` / venv are
  correct.
- It re-runs on every install and upgrade, so it **must be idempotent**: test before creating, or just use
  `pip install --upgrade`.
- Default timeout is 300 s, configurable up to 1800 s; a timeout kills the process tree.
- It inherits Cuby's process environment (proxy, certificates, `HOME`), which `setup.env` overrides, and gets
  `APP_ROOT` injected.
- Only `${APP_ROOT}` / `${CUBY_USER_DATA}` are allowed: install happens before login, so `${APP_DATA}` doesn't exist
  yet.
- On failure the previous version is restored, the registry is not updated, and `.setup-logs/<id>.log` gets the full
  output (the UI only shows the tail).
- `setup` cannot read credentials. Move anything that needs secrets to first launch, not here.

Offline distribution can lean on `--find-links wheels`: ship the `.whl` files in the package and let install unpack them
locally, with no network and no PyPI. Those `wheels/` files count against the 20,000-file limit.

## What install actually does

Knowing the order tells you which step a failure came from:

1. Read the zip, drop directory entries and junk (`.DS_Store`, `Thumbs.db`, `__MACOSX/`), validate paths and file count;
2. Detect the package root and read the **link text** of every symlink (links are not created yet);
3. Unpack into `$CUBY_USER_APPS_DIR/.install-XXXX/` and restore modes from `unixPermissions`;
4. Validate link targets (pure path arithmetic, reject on escape), read `app.json`, validate the manifest;
5. Rename the old version to `<id>.old-<timestamp>` and rename the staging directory to `<id>/` (same filesystem, so
   it's atomic);
6. Create symlinks → check UI entries exist → probe the runtime (including version) → run `setup`;
7. SHA-256 the directory that actually landed (**dependencies from `setup` included**), write `registry.json`, and drop
   the backup.

Any failure deletes the new directory, restores the old version, and leaves the registry untouched. A failed install
never leaves half an app behind and never displaces a working version.

## Post-install checks

```sh
# 1. Landing directory and modes
ls -l "$CUBY_USER_APPS_DIR/<id>/runtime/current/bin/"     # defaults to ~/.cuby/apps/<id>

# 2. The registry has a record (id / version / hash)
cat "$CUBY_USER_APPS_DIR/registry.json"

# 3. Full output from a failed setup
cat "$CUBY_USER_APPS_DIR/.setup-logs/<id>.log"
```

In the UI: the entry shows up in the sidebar, the status dot is green, and opening it renders the home page.
A red dot means reading `<userData>/logs/apps/<id>.log` (default `~/.cuby/logs/apps/<id>.log`, rotated to `.log.1`
past 2 MB): the app's own stderr is there in full, while the UI only surfaces the last 4 KB.

## Troubleshooting

| Symptom | Cause |
|---|---|
| "app package root is missing app.json" | The manifest is nested two levels deep, or the archive has several top-level entries |
| "too many files" | Over 20k files — usually an uncleaned `__pycache__` or a full `node_modules` |
| "unpacked size exceeds the limit" | Over 1 GB — typically a venv or model weights inside the package |
| "absolute path" / "invalid path" in the package | Backslash paths, `..`, or odd paths from Windows Explorer's "Send to > Compressed folder" |
| `EACCES` on macOS/Linux, status `failed` | The executable bit didn't survive: missing `chmod +x`, or `Compress-Archive` |
| Installs on Windows but reads fail with `ENOENT` | A file symlink couldn't be created (no developer mode); install should have failed loudly — check whether the upload path was bypassed |
| Install rejected with a version mismatch | The bundled interpreter disagrees with `runtime.version`; verify with `python -V` / `node -v` |
| Installs fine, red dot with "exited right after start" | Read `logs/apps/<id>.log`: usually a wrong `server.command` path or `cwd` |
| `setup` failed and rolled back | Read the end of `.setup-logs/<id>.log`; for offline installs confirm `wheels/` has a wheel for the target platform |

## Three things before you ship

1. **Install it on a clean machine**: empty `~/.cuby/apps`, no system Python / Node, so the bundled runtime path is
   proven.
2. **Walk the upgrade path**: install v2 over v1 with the same `id`, confirm the old directory is replaced, `setup` is
   idempotent, and user data (`${APP_DATA}`) survives.
3. **Confirm the package is trusted code**: a v1 app server has no OS sandbox, so installing a package runs its code as
   your user. Only install packages from sources you trust.

## References

- [Developer guide](./app-dev-guide.md) — manifest fields, server / UI contracts, CSP, display modes
- [App package design](../superpowers/specs/2026-11-21-cuby-app-packages-design.md) — the trade-offs behind limits,
  symlinks, and `setup`
- `App/memmy-agent/src/apps/install.ts` — installer implementation
- `App/memmy-agent/src/apps/setup.ts` — install-time hook
- `apps/example-notes/` — smallest packageable example
