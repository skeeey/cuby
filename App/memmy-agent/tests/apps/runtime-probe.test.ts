import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseAppManifest } from "@memmy/local-api-contracts";
import {
  AppRuntimeError,
  assertRuntimeUsable,
  describeAppStartFailure,
  resolveOnPath,
  resolveServerCommand,
} from "../../src/apps/runtime-probe.js";

function manifest(overrides: Record<string, unknown> = {}) {
  return parseAppManifest({
    schemaVersion: 1,
    id: "probe-app",
    name: "Probe App",
    version: "1.0.0",
    engines: { cuby: ">=0.0.1" },
    server: { transport: "stdio", command: "node", args: ["server.mjs"] },
    capabilities: { appToolCalls: [], appMessages: "allow" },
    ...overrides,
  });
}

function tempApp(): string {
  return mkdtempSync(path.join(tmpdir(), "cuby-runtime-"));
}

describe("resolveServerCommand", () => {
  it("picks the entry for the running platform", () => {
    const appRoot = tempApp();
    const resolved = resolveServerCommand({
      manifest: manifest({
        server: {
          transport: "stdio",
          command: { "win32-x64": "runtime/win/python.exe", "darwin-arm64": "runtime/mac/python3" },
        },
      }),
      appRoot,
      platformKey: "darwin-arm64",
    });

    expect(resolved.command).toBe(path.join(appRoot, "runtime", "mac", "python3"));
    expect(resolved.source).toBe("bundled");
  });

  it("refuses commands that resolve outside the package", () => {
    const appRoot = tempApp();
    expect(() => resolveServerCommand({
      manifest: manifest({
        server: { transport: "stdio", command: "../../bin/python3" },
      }),
      appRoot,
    })).toThrow(AppRuntimeError);
  });

  it("refuses a bare command when the manifest promises a bundled runtime", () => {
    const appRoot = tempApp();
    expect(() => resolveServerCommand({
      manifest: manifest({ runtime: { kind: "python", version: "3.12", bundled: true } }),
      appRoot,
    })).toThrow(/自带运行时/);
  });

  it("treats a bare command as a system command", () => {
    const resolved = resolveServerCommand({ manifest: manifest(), appRoot: tempApp() });
    expect(resolved.source).toBe("system");
    expect(resolved.command).toBe("node");
  });
});

describe("resolveOnPath", () => {
  it("finds node on the real PATH", () => {
    expect(resolveOnPath("node")).toMatch(/node(\.exe)?$/i);
  });

  it("returns null for a command that is not installed", () => {
    expect(resolveOnPath("cuby-no-such-runtime-xyz")).toBeNull();
  });
});

describe("assertRuntimeUsable", () => {
  it("reports a bundled runtime missing from the package, naming the platform", async () => {
    const appRoot = tempApp();
    const resolved = resolveServerCommand({
      manifest: manifest({
        runtime: { kind: "python", version: "3.12", bundled: true },
        server: { transport: "stdio", command: "runtime/win/python.exe" },
      }),
      appRoot,
      platformKey: "win32-x64",
    });

    await expect(assertRuntimeUsable({ manifest: manifest(), resolved, appRoot }))
      .rejects.toThrow(/win32-x64/);
  });

  it("reports a system runtime that is not installed", async () => {
    const appRoot = tempApp();
    const missing = manifest({
      server: { transport: "stdio", command: "cuby-no-such-runtime-xyz" },
    });
    const resolved = resolveServerCommand({ manifest: missing, appRoot });

    await expect(assertRuntimeUsable({ manifest: missing, resolved, appRoot }))
      .rejects.toThrow(/PATH/);
  });

  it("refuses a system runtime unless the dev flag allows it", async () => {
    const appRoot = tempApp();
    const pythonApp = manifest({
      runtime: { kind: "python", version: "3.12", bundled: false },
      server: { transport: "stdio", command: "python3" },
    });
    const resolved = resolveServerCommand({ manifest: pythonApp, appRoot });

    await expect(assertRuntimeUsable({
      manifest: pythonApp,
      resolved,
      appRoot,
      env: { PATH: process.env.PATH, CUBY_ALLOW_SYSTEM_RUNTIME: "" },
    })).rejects.toThrow(/仅允许在开发构建/);
  });

  it("checks the declared version when starting", async () => {
    const appRoot = tempApp();
    const app = manifest({ runtime: { kind: "node", version: "0.0.1", bundled: false } });
    const resolved = { command: process.execPath, source: "system" as const, platformKey: "test" };

    await expect(assertRuntimeUsable({
      manifest: app,
      resolved,
      appRoot,
      env: { ...process.env, CUBY_ALLOW_SYSTEM_RUNTIME: "1" },
    })).rejects.toThrow(/需要 Node\.js 0\.0\.1/);
  });

  it("accepts a matching version and returns the resolved binary", async () => {
    const appRoot = tempApp();
    const app = manifest({ runtime: { kind: "node", version: ">=18", bundled: false } });
    const resolved = { command: process.execPath, source: "system" as const, platformKey: "test" };

    const usable = await assertRuntimeUsable({
      manifest: app,
      resolved,
      appRoot,
      env: { ...process.env, CUBY_ALLOW_SYSTEM_RUNTIME: "1" },
    });
    expect(usable.command).toBe(process.execPath);
    expect(usable.version).toMatch(/^\d+\.\d+/);
  });

  it("does not probe a version for a frozen binary", async () => {
    const appRoot = tempApp();
    const app = manifest({ runtime: { kind: "binary", version: "1.0", bundled: false } });
    const resolved = { command: process.execPath, source: "system" as const, platformKey: "test" };

    // A frozen binary has no `--version` flag; the declared version is advisory.
    const usable = await assertRuntimeUsable({
      manifest: app,
      resolved,
      appRoot,
      env: { ...process.env, CUBY_ALLOW_SYSTEM_RUNTIME: "1" },
    });
    expect(usable.version).toBeNull();
  });

  it("reports an interpreter that cannot answer --version", async () => {
    if (process.platform === "win32") return;
    const appRoot = tempApp();
    mkdirSync(path.join(appRoot, "runtime"), { recursive: true });
    const script = path.join(appRoot, "runtime", "python3");
    writeFileSync(script, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const app = manifest({
      runtime: { kind: "python", version: "3.12", bundled: true },
      server: { transport: "stdio", command: "runtime/python3" },
    });
    const resolved = { command: script, source: "bundled" as const, platformKey: "test" };

    await expect(assertRuntimeUsable({ manifest: app, resolved, appRoot }))
      .rejects.toThrow(/无法通过 --version/);
  });

  it("rejects a file without the execute bit on posix", async () => {
    if (process.platform === "win32") return;
    const appRoot = tempApp();
    mkdirSync(path.join(appRoot, "runtime"), { recursive: true });
    const script = path.join(appRoot, "runtime", "python3");
    writeFileSync(script, "#!/bin/sh\n", { mode: 0o644 });
    const resolved = { command: script, source: "bundled" as const, platformKey: "test" };

    await expect(assertRuntimeUsable({ manifest: manifest(), resolved, appRoot }))
      .rejects.toThrow(/执行权限/);
  });
});

describe("describeAppStartFailure", () => {
  it("explains an opaque protocol-level spawn failure", () => {
    const message = describeAppStartFailure(new Error("MCP error -32000: Connection closed"), "/tmp/app/python");
    expect(message).toContain("启动后立即退出");
    expect(message).toContain("/tmp/app/python");
  });

  it("keeps a missing binary recognizable", () => {
    expect(describeAppStartFailure(new Error("spawn node ENOENT"), "node")).toMatch(/未找到可执行文件/);
  });

  it("leaves unrelated messages alone", () => {
    expect(describeAppStartFailure(new Error("boom"))).toBe("boom");
  });
});
