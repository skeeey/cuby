# Memory

`Memory` is Cuby's local-first memory service. It stores data in SQLite by
default and exposes memory operations through an HTTP service and the
`cuby-memory` CLI.

The npm package name is still `@memmy/memory` and the installed binary is still
`memmy-memory`; only the displayed command name was renamed. See
[Renamed from Memmy](#renamed-from-memmy) for the full mapping.

## Requirements

- Node.js 20 or later
- npm

## Development

Run the main workflows from the repository root:

```bash
npm run memory:serve:dev
npm run memory:test
npm run memory:lint
npm run memory:build
```

The development server entry point is `Memory/src/server/index.ts`. After a
build, the server entry point is `Memory/dist/src/server/index.js`, and it can be
started with:

```bash
npm run memory:serve
```

## Running the service

| Setting | Default |
| --- | --- |
| Endpoint | `http://127.0.0.1:28960` |
| SQLite database | `~/.cuby/memory-service/memory.sqlite` |
| Configuration file | `~/.cuby/config.yaml` |
| Listen host | `127.0.0.1` (loopback only) |

Override the defaults after `--`:

```bash
npm run memory:serve:dev -- \
  --host 127.0.0.1 \
  --port 28960 \
  --db ~/.cuby/memory-service/memory.sqlite \
  --config ~/.cuby/config.yaml
```

`--sqlite-path` is an alias for `--db`. The listen address must stay inside the
loopback range; the service refuses to bind a public interface.

The built-in Memory panel is available at `/` and `/viewer`.

## Configuration

Unless `--config` is provided, the service checks these locations in order:

```text
CUBY_CONFIG
~/.cuby/config.yaml
```

A minimal local configuration is:

```yaml
memmyMemory:
  version: 1
  storage:
    mode: local
    backend: sqlite
    sqlitePath: ~/.cuby/memory-service/memory.sqlite
    endpoint: http://127.0.0.1:28960
    # token: local-token   # uncomment to require a bearer token
  embedding:
    provider: local
```

The top-level key is still `memmyMemory`. That key is the current schema, not a
leftover alias: it stays because it is written in user-owned `config.yaml`
files. Settings live directly under it.

`profiles` and `activeProfile` are legacy. The loader now rejects them with
`memmyMemory legacy profiles require the registered runtime config migration`,
so put `embedding`, `summary`, and `evolution` at `memmyMemory.<section>` rather
than under a named profile.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `CUBY_CONFIG` | Configuration file path |
| `CUBY_MEMORY_HOME` | Service home; the default database lives in `<home>/memory.sqlite` |
| `CUBY_MEMORY_HOST` | Listen host; defaults to `127.0.0.1` |
| `CUBY_MEMORY_PORT` | Listen port; defaults to `28960` |
| `CUBY_MEMORY_DB` | SQLite database path |
| `CUBY_MEMORY_URL` | Storage endpoint written into the effective config |
| `CUBY_MEMORY_TOKEN` | Bearer token for local HTTP auth |
| `CUBY_MEMORY_MODE` | Storage mode: `local`, `cloud`, or `dev` |
| `CUBY_MEMORY_BACKEND` | Storage backend, `sqlite` by default |
| `CUBY_EMBEDDING_MAX_INPUT_TOKENS` | Per-input budget for remote embedding calls |

The `MEMORY_SERVICE_HOST`, `MEMORY_SERVICE_PORT`, `MEMORY_SERVICE_DB`,
`MEMORY_SERVICE_URL`, `MEMORY_SERVICE_TOKEN`, and `MEMORY_SERVICE_HOME` aliases
are also accepted. The old `MEMMY_MEMORY_*` and `MEMMY_CONFIG` names are **not**
read any more.

OpenAI-compatible embedding inputs are tokenized and split automatically with
a conservative 7,500-token per-input budget. Set
`memmyMemory.embedding.maxInputTokens` or
`CUBY_EMBEDDING_MAX_INPUT_TOKENS` to use a smaller budget for a provider with
a shorter context window.

Summary-model calls are clipped before the request when their estimated input
would exceed `min(7,000, 8,192 − outputTokens − 512)` tokens; summary output is
capped at 4,096 tokens. The largest summary operation reserves its evidence
budget rather than asking for the whole 8K window as output.

When `storage.token`, `CUBY_MEMORY_TOKEN`, or `MEMORY_SERVICE_TOKEN` is set,
all HTTP routes except `GET /api/v1/health` require that token as a bearer token
or `x-api-key`.

## CLI

Run the CLI directly from source inside the `Memory/` directory:

```bash
npx tsx src/cli/index.ts health --url http://127.0.0.1:28960
```

After building, use the compiled entry point:

```bash
node dist/src/cli/index.js health --url http://127.0.0.1:28960
```

Available commands:

```text
cuby-memory init
cuby-memory install
cuby-memory upgrade
cuby-memory serve
cuby-memory stop
cuby-memory service start|stop|status|repair-launcher
cuby-memory health
cuby-memory reload-config
cuby-memory session open
cuby-memory session close <sessionId>
cuby-memory turn start
cuby-memory turn complete <turnId>
cuby-memory search <query>
cuby-memory add <content>
cuby-memory get <id>
cuby-memory get <id> --verbose
cuby-memory delete <id>
cuby-memory raw <method> <path>
```

Use `--url`, `--token`, `--user-id`, `--source`, or `--config` to select the
target service and namespace for an individual command.

`cuby-memory get` prints compact, agent-readable content by default. Add
`--verbose` to inspect the complete JSON detail response.

`cuby-memory serve` does not start the local HTTP service. It only reports how
to connect this standalone CLI to an external Memory service.

For npm package installation and agent-skill setup, see
[`src/cli/npm/README.md`](src/cli/npm/README.md). For the integration-test
layout, see [`tests/service/README.md`](tests/service/README.md).

## Renamed from Memmy

The product was renamed from Memmy to Cuby, but npm package names and internal
identifiers were intentionally kept. When reading older documentation or
scripts, apply this mapping:

| Old (Memmy) | Current (Cuby) |
| --- | --- |
| `http://127.0.0.1:18960` | `http://127.0.0.1:28960` |
| `~/.memmy/memory-service/memory.sqlite` | `~/.cuby/memory-service/memory.sqlite` |
| `~/.memmy/config.yaml` | `~/.cuby/config.yaml` |
| `MEMMY_CONFIG` | `CUBY_CONFIG` |
| `MEMMY_MEMORY_HOST/PORT/DB/TOKEN` | `CUBY_MEMORY_HOST/PORT/DB/TOKEN` |
| `MEMMY_EMBEDDING_MAX_INPUT_TOKENS` | `CUBY_EMBEDDING_MAX_INPUT_TOKENS` |
| `memmy-memory` (displayed name) | `cuby-memory` |

Not renamed: the `@memmy/memory` package, the `memmy-memory` npm binary, the
`memmyMemory` config key, and data under `~/.memmy`, which Cuby does not read or
migrate.
