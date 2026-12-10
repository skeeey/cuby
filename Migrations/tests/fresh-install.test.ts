import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { migrations } from "../src/registry.js";
import { runMigrations } from "../src/runner.js";
import { getMigrationStatePaths } from "../src/state-store.js";
import type { MigrationLogger, RunMigrationsOptions } from "../src/types.js";

/**
 * Cuby v2.0.0 is the first shipped version, so every user starts from an empty
 * profile. The registry still carries the memmy v1.x migrations, and the runner
 * applies every definition whose id is absent from the state file — it never
 * compares `introducedIn` against the running app version. These tests pin the
 * resulting contract: a fresh install must not create data, must never change
 * anything it scans, and must leave the config file byte-identical.
 */

/** Workspace and session-dag scans succeed on an empty profile with nothing to do. */
const EMPTY_SCAN_MIGRATIONS = [
  "v1.0.4/0001-add-webui-session-binding",
  "v1.0.7/0003-normalize-goal-state",
  "v1.0.7/0004-add-goal-dag-boundary",
] as const;

/** Every definition that needs a runtime config file it must not create. */
const CONFIG_MIGRATIONS = [
  "v1.0.7/0001-normalize-runtime-model-catalog",
  "v1.0.7/0002-import-legacy-app-state-model-config",
  "v1.0.9/0001-repair-runtime-model-catalog",
  "v1.1.2/0001-upgrade-summary-timeout",
  "v1.1.6/0001-add-open-computer-use-mcp",
  "v1.1.9/0001-remove-legacy-memory-embedding",
] as const;

const temporaryDirectories: string[] = [];

function logger(): MigrationLogger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

async function workspace(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "cuby-fresh-install-"));
  temporaryDirectories.push(directory);
  return fs.realpath(directory);
}

function options(
  agentWorkspace: string,
  overrides: Partial<RunMigrationsOptions["targets"]> = {},
): RunMigrationsOptions {
  return {
    targets: {
      agentWorkspace,
      runtimeConfigFile: path.join(agentWorkspace, "config.yaml"),
      sessionDagDir: path.join(agentWorkspace, "session-dag"),
      ...overrides,
    },
    logger: logger(),
  };
}

async function entries(directory: string): Promise<string[]> {
  return (await fs.readdir(directory)).sort();
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("fresh install", () => {
  it("defers every config migration and leaves workspace scans empty", async () => {
    const profileWorkspace = await workspace();

    const result = await runMigrations(options(profileWorkspace));

    expect(result.applied.map((item) => item.id)).toEqual([...EMPTY_SCAN_MIGRATIONS]);
    expect(result.results).toEqual({ scanned: 0, changed: 0, ignored: 0 });
    expect(result.deferred).toEqual([...CONFIG_MIGRATIONS]);
    expect([...result.applied.map((item) => item.id), ...result.deferred].sort()).toEqual(
      migrations.map((definition) => definition.id).sort(),
    );

    const state = await fs.readFile(
      getMigrationStatePaths(profileWorkspace).file,
      "utf8",
    );
    expect(JSON.parse(state).applied.map((item: { id: string }) => item.id)).toEqual([
      ...EMPTY_SCAN_MIGRATIONS,
    ]);
  });

  it("creates no config, database, session or DAG content", async () => {
    const profileWorkspace = await workspace();
    const appDatabaseFile = path.join(profileWorkspace, "app.sqlite");

    await runMigrations(options(profileWorkspace, { appDatabaseFile }));

    await expect(
      fs.access(path.join(profileWorkspace, "config.yaml")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.access(appDatabaseFile)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      fs.access(path.join(profileWorkspace, "sessions")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      fs.access(path.join(profileWorkspace, "session-dag")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    // Only the runner's own lock/state directory may appear.
    expect(await entries(profileWorkspace)).toEqual([".cuby-migrations"]);
  });

  it("stays retryable until a real config exists, then applies the pending work once", async () => {
    const profileWorkspace = await workspace();
    const configPath = path.join(profileWorkspace, "config.yaml");

    const first = await runMigrations(options(profileWorkspace));
    const second = await runMigrations(options(profileWorkspace));
    // A deferred migration records nothing, so it must remain eligible.
    expect(first.deferred).toEqual([...CONFIG_MIGRATIONS]);
    expect(second.deferred).toEqual([...CONFIG_MIGRATIONS]);
    expect(second.skipped).toEqual([...EMPTY_SCAN_MIGRATIONS]);

    await fs.writeFile(configPath, "{}\n");
    const third = await runMigrations(options(profileWorkspace));
    const fourth = await runMigrations(options(profileWorkspace));

    expect(third.applied.map((item) => item.id)).toEqual([
      "v1.0.7/0001-normalize-runtime-model-catalog",
      "v1.0.9/0001-repair-runtime-model-catalog",
      "v1.1.2/0001-upgrade-summary-timeout",
      "v1.1.6/0001-add-open-computer-use-mcp",
      "v1.1.9/0001-remove-legacy-memory-embedding",
    ]);
    expect(third.deferred).toEqual(["v1.0.7/0002-import-legacy-app-state-model-config"]);
    expect(fourth.applied).toEqual([]);
    expect([...fourth.skipped].sort()).toEqual(
      [...EMPTY_SCAN_MIGRATIONS, ...third.applied.map((item) => item.id)].sort(),
    );
  });

  it("keeps the computer-use server the desktop first-launch defaults wrote", async () => {
    const profileWorkspace = await workspace();
    const configPath = path.join(profileWorkspace, "config.yaml");
    // preparePackagedRuntimeConfig writes this block before migrations run.
    await fs.writeFile(
      configPath,
      [
        "tools:",
        "  mcpServers:",
        "    open_computer_use:",
        '      type: "stdio"',
        '      command: "open-computer-use"',
        "      args:",
        '        - "mcp"',
        "",
      ].join("\n"),
    );

    const result = await runMigrations(options(profileWorkspace));

    expect(result.applied.find((item) => item.id === "v1.1.6/0001-add-open-computer-use-mcp"))
      .toMatchObject({ result: { scanned: 1, changed: 0, ignored: 1 } });
    // The writer re-serializes YAML, so compare parsed content rather than bytes.
    const config = parse(await fs.readFile(configPath, "utf8"));
    expect(config.tools.mcpServers.open_computer_use).toEqual({
      type: "stdio",
      command: "open-computer-use",
      args: ["mcp"],
    });
  });

  it("never overwrites a user-authored computer-use server", async () => {
    const profileWorkspace = await workspace();
    const configPath = path.join(profileWorkspace, "config.yaml");
    await fs.writeFile(
      configPath,
      [
        "tools:",
        "  mcpServers:",
        "    open_computer_use:",
        '      type: "stdio"',
        '      command: "/opt/custom/ocu"',
        "      args:",
        '        - "mcp"',
        '        - "--verbose"',
        "      enabledTools:",
        '        - "list_apps"',
        "",
      ].join("\n"),
    );

    await runMigrations(options(profileWorkspace));

    const config = parse(await fs.readFile(configPath, "utf8"));
    expect(config.tools.mcpServers.open_computer_use).toEqual({
      type: "stdio",
      command: "/opt/custom/ocu",
      args: ["mcp", "--verbose"],
      enabledTools: ["list_apps"],
    });
  });

  it("reports no migration errors on a fresh profile", async () => {
    const profileWorkspace = await workspace();
    const migrationLogger = logger();

    await runMigrations({ ...options(profileWorkspace), logger: migrationLogger });

    expect(migrationLogger.error).not.toHaveBeenCalled();
    expect(
      vi.mocked(migrationLogger.info).mock.calls.filter(
        ([event]) => event === "migration_failed",
      ),
    ).toEqual([]);
  });
});
