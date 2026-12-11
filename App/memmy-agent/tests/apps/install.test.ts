import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { AppInstallError, assertSafeZipName, installAppPackage } from "../../src/apps/install.js";
import { AppManager } from "../../src/apps/manager.js";
import type { AppRoots } from "../../src/apps/roots.js";

const MANIFEST = {
  schemaVersion: 1,
  id: "demo-app",
  name: "Demo App",
  version: "1.0.0",
  engines: { cuby: ">=0.0.1" },
  server: { transport: "stdio", command: "node", args: ["server.mjs"], cwd: "${APP_ROOT}" },
  ui: {
    resources: [{ uri: "ui://demo-app/home", entry: "ui/index.html" }],
    defaultResourceUri: "ui://demo-app/home",
  },
  capabilities: { appToolCalls: ["hello"], appMessages: "allow" },
};

function roots(): AppRoots {
  const dir = mkdtempSync(path.join(tmpdir(), "cuby-app-install-"));
  return {
    bundled: null,
    user: path.join(dir, "apps"),
    data: path.join(dir, "app-data"),
    dev: [],
  };
}

async function packageWith(files: Record<string, string | object>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, value] of Object.entries(files)) {
    zip.file(name, typeof value === "string" ? value : JSON.stringify(value, null, 2));
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("installAppPackage", () => {
  it("installs a package whose manifest sits inside a single top folder", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "demo-app/app.json": MANIFEST,
      "demo-app/server.mjs": "console.log('hi')",
      "demo-app/ui/index.html": "<html></html>",
      "__MACOSX/demo-app/._app.json": "junk",
    });

    const installed = await installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" });

    expect(installed.replaced).toBe(false);
    expect(installed.entry.id).toBe("demo-app");
    expect(installed.entry.source).toBe("user");
    expect(existsSync(path.join(userRoots.user, "demo-app", "ui", "index.html"))).toBe(true);
    expect(existsSync(path.join(userRoots.user, "demo-app", "__MACOSX"))).toBe(false);

    const registry = JSON.parse(readFileSync(path.join(userRoots.user, "registry.json"), "utf8"));
    expect(registry.apps).toEqual([
      expect.objectContaining({ id: "demo-app", version: "1.0.0", path: "demo-app" }),
    ]);
    expect(registry.apps[0].hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("replaces an existing version and keeps other apps in the registry", async () => {
    const userRoots = roots();
    mkdirSync(userRoots.user, { recursive: true });
    writeFileSync(
      path.join(userRoots.user, "registry.json"),
      JSON.stringify({
        schemaVersion: 1,
        hostApiVersion: 1,
        apps: [{ id: "other-app", version: "0.1.0", path: "other-app", hash: "abc" }],
      }),
    );

    const first = await packageWith({
      "app.json": MANIFEST,
      "server.mjs": "1",
      "ui/index.html": "v1",
    });
    await installAppPackage({ roots: userRoots, zip: first, fileName: "demo.zip" });

    const upgraded = {
      ...MANIFEST,
      version: "1.1.0",
      ui: MANIFEST.ui,
    };
    const second = await packageWith({
      "app.json": upgraded,
      "server.mjs": "2",
      "ui/index.html": "v2",
    });
    const installed = await installAppPackage({ roots: userRoots, zip: second, fileName: "demo.zip" });

    expect(installed.replaced).toBe(true);
    expect(readFileSync(path.join(userRoots.user, "demo-app", "ui", "index.html"), "utf8")).toBe("v2");

    const registry = JSON.parse(readFileSync(path.join(userRoots.user, "registry.json"), "utf8"));
    expect(registry.apps.map((app: { id: string; version: string }) => [app.id, app.version])).toEqual([
      ["demo-app", "1.1.0"],
      ["other-app", "0.1.0"],
    ]);
  });

  it("rejects archive names that could escape the app folder", () => {
    for (const name of ["../escape.txt", "/etc/passwd", "C:/Windows/x", "a\\b.txt", "a/../../b"]) {
      expect(() => assertSafeZipName(name)).toThrow(AppInstallError);
    }
    expect(() => assertSafeZipName("ui/index.html")).not.toThrow();
  });

  it("rejects packages without app.json and leaves no staging folder behind", async () => {
    const userRoots = roots();
    const zip = await packageWith({ "ui/index.html": "x", "server.mjs": "y" });

    await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
      .rejects.toThrow(/app\.json/);

    const leftovers = existsSync(userRoots.user) ? readdirSync(userRoots.user) : [];
    expect(leftovers).toEqual([]);
  });

  it("rejects a manifest whose UI entry is missing from the archive", async () => {
    const userRoots = roots();
    const zip = await packageWith({ "app.json": MANIFEST, "server.mjs": "" });

    await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
      .rejects.toThrow(/UI/);
  });

  it("rejects non-zip and empty bodies", async () => {
    const userRoots = roots();
    await expect(installAppPackage({ roots: userRoots, zip: Buffer.from("not a zip"), fileName: "x.zip" }))
      .rejects.toBeInstanceOf(AppInstallError);
    await expect(installAppPackage({ roots: userRoots, zip: Buffer.alloc(0), fileName: "x.zip" }))
      .rejects.toThrow(/为空/);
    await expect(installAppPackage({ roots: userRoots, zip: Buffer.from("x"), fileName: "x.tar" }))
      .rejects.toThrow(/zip/);
  });

  it("rejects a package whose interpreter is not on this machine", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "app.json": {
        ...MANIFEST,
        server: { transport: "stdio", command: "cuby-no-such-runtime-xyz", args: [], cwd: "${APP_ROOT}" },
      },
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });

    await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
      .rejects.toThrow(/PATH/);
  });

  it("rejects a bundled runtime that the package does not carry", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "app.json": {
        ...MANIFEST,
        runtime: { kind: "python", version: "3.12", bundled: true },
        server: { transport: "stdio", command: "runtime/python/bin/python3", args: ["server.py"] },
      },
      "ui/index.html": "<html></html>",
    });

    await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
      .rejects.toThrow(/缺少/);
  });

  it("keeps the execute bit of files inside the package", async () => {
    if (process.platform === "win32") return;
    const userRoots = roots();
    const zip = new JSZip();
    zip.file("app.json", JSON.stringify({
      ...MANIFEST,
      runtime: { kind: "binary", version: "1.0", bundled: true },
      server: { transport: "stdio", command: "runtime/app-server", args: [] },
    }, null, 2));
    zip.file("ui/index.html", "<html></html>");
    zip.file("runtime/app-server", "#!/bin/sh\n", { unixPermissions: 0o755 });
    // Without `platform: "UNIX"` JSZip writes DOS attributes and the mode above
    // is lost, so the assertion would fail for a packaging reason rather than a
    // chmod one.
    const buffer = await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" });

    await installAppPackage({ roots: userRoots, zip: buffer, fileName: "demo.zip" });

    const { mode } = statSync(path.join(userRoots.user, "demo-app", "runtime", "app-server"));
    expect(mode & 0o111).not.toBe(0);
  });

  it("runs the setup hook inside the final installed directory", async () => {
    const userRoots = roots();
    const writer = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "fs.writeFileSync(path.join(process.env.APP_ROOT, 'setup.json'), JSON.stringify({",
      "  cwd: process.cwd(),",
      "  root: process.env.APP_ROOT,",
      "  cache: process.env.SETUP_CACHE,",
      "}));",
    ].join(" ");
    const zip = await packageWith({
      "app.json": {
        ...MANIFEST,
        setup: {
          command: "node",
          args: ["-e", writer],
          env: { SETUP_CACHE: "${APP_ROOT}/.cache" },
        },
      },
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });

    const installed = await installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" });

    const record = JSON.parse(
      readFileSync(path.join(installed.entry.path, "setup.json"), "utf8"),
    );
    // Not the staging folder: a venv bakes its own path in, so setup must see
    // the directory the app will actually run from.
    expect(record.cwd).toBe(installed.entry.path);
    expect(record.root).toBe(installed.entry.path);
    // Substitution is textual, exactly like `server.env`: separators are not
    // rewritten, so a value may legitimately be a URL or an option string.
    expect(path.normalize(record.cache)).toBe(path.join(installed.entry.path, ".cache"));
    // The recorded hash covers what setup produced, not just the archive.
    expect(installed.entry.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("restores the previous version when the setup hook fails", async () => {
    const userRoots = roots();
    const first = await packageWith({
      "app.json": MANIFEST,
      "server.mjs": "",
      "ui/index.html": "v1",
    });
    await installAppPackage({ roots: userRoots, zip: first, fileName: "demo.zip" });

    const second = await packageWith({
      "app.json": {
        ...MANIFEST,
        version: "1.1.0",
        setup: { command: "node", args: ["-e", "console.error('missing dependency: pdfium'); process.exit(3)"] },
      },
      "server.mjs": "",
      "ui/index.html": "v2",
    });

    await expect(installAppPackage({ roots: userRoots, zip: second, fileName: "demo.zip" }))
      .rejects.toThrow(/退出码 3[\s\S]*pdfium/);

    expect(readFileSync(path.join(userRoots.user, "demo-app", "ui", "index.html"), "utf8")).toBe("v1");
    const registry = JSON.parse(readFileSync(path.join(userRoots.user, "registry.json"), "utf8"));
    expect(registry.apps[0].version).toBe("1.0.0");
    // The failed attempt leaves only its log; the working install is untouched.
    expect(readdirSync(userRoots.user).sort()).toEqual([".setup-logs", "demo-app", "registry.json"]);
    expect(existsSync(path.join(userRoots.user, ".setup-logs", "demo-app.log"))).toBe(true);
  });

  it("leaves nothing behind when a first install fails its setup", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "app.json": {
        ...MANIFEST,
        setup: { command: "node", args: ["-e", "process.exit(1)"] },
      },
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });

    await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
      .rejects.toBeInstanceOf(AppInstallError);
    expect(existsSync(path.join(userRoots.user, "demo-app"))).toBe(false);
    expect(existsSync(path.join(userRoots.user, "registry.json"))).toBe(false);
    expect(readFileSync(path.join(userRoots.user, ".setup-logs", "demo-app.log"), "utf8"))
      .toContain("退出码 1");
  });

  it("stops a setup hook that never finishes", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "app.json": {
        ...MANIFEST,
        setup: { command: "node", args: ["-e", "setTimeout(() => {}, 60_000)"] },
      },
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });

    const started = Date.now();
    await expect(installAppPackage({
      roots: userRoots,
      zip,
      fileName: "demo.zip",
      setupTimeoutMs: 300,
    })).rejects.toThrow(/超时/);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(existsSync(path.join(userRoots.user, "demo-app"))).toBe(false);
  });

  it("rejects a package whose setup script it forgot to ship", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "app.json": { ...MANIFEST, setup: { command: "runtime/setup.sh" } },
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });

    await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
      .rejects.toThrow(/初始化脚本/);
    expect(readdirSync(userRoots.user)).toEqual([]);
  });

  it("keeps symlinks that stay inside the package", async () => {
    const userRoots = roots();
    const zip = new JSZip();
    zip.file("app.json", JSON.stringify(MANIFEST, null, 2));
    zip.file("server.mjs", "");
    zip.file("ui/index.html", "<html></html>");
    zip.file("runtime/versions/v1/keep.txt", "kept");
    zip.file("runtime/current", "versions/v1", { unixPermissions: 0o120777 });
    // `platform: "UNIX"` is what makes JSZip round-trip the mode; without it the
    // entry is written as a plain file and the link never exists.
    const buffer = await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" });

    await installAppPackage({ roots: userRoots, zip: buffer, fileName: "demo.zip" });

    const appDir = path.join(userRoots.user, "demo-app");

    // A directory link has to survive the staging -> final rename. Windows can
    // only do this with a junction (absolute target), which is exactly why the
    // links are created after the swap rather than before it.
    const dirLink = path.join(appDir, "runtime", "current");
    expect(lstatSync(dirLink).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(dirLink, "keep.txt"), "utf8")).toBe("kept");
  });

  it("keeps file symlinks that stay inside the package", async () => {
    // File links need real symlink support, which unprivileged Windows lacks;
    // the refusal path is covered by its own test below.
    if (process.platform === "win32") return;
    const userRoots = roots();
    const zip = new JSZip();
    zip.file("app.json", JSON.stringify(MANIFEST, null, 2));
    zip.file("server.mjs", "");
    zip.file("ui/index.html", "<html></html>");
    zip.file("runtime/lib/libfoo.so.1.0.0", "payload");
    // `zip -y` stores the target as the entry's content and its mode as 0o120777.
    zip.file("runtime/lib/libfoo.so.1", "libfoo.so.1.0.0", { unixPermissions: 0o120777 });

    await installAppPackage({
      roots: userRoots,
      zip: await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }),
      fileName: "demo.zip",
    });

    const fileLink = path.join(userRoots.user, "demo-app", "runtime", "lib", "libfoo.so.1");
    expect(lstatSync(fileLink).isSymbolicLink()).toBe(true);
    expect(readlinkSync(fileLink).split(path.sep).join("/")).toBe("libfoo.so.1.0.0");
    expect(readFileSync(fileLink, "utf8")).toBe("payload");
  });

  it("refuses a file symlink it cannot create instead of faking a directory", async () => {
    if (process.platform !== "win32") return;
    const userRoots = roots();
    const zip = new JSZip();
    zip.file("app.json", JSON.stringify(MANIFEST, null, 2));
    zip.file("server.mjs", "");
    zip.file("ui/index.html", "<html></html>");
    zip.file("runtime/keep.txt", "kept");
    zip.file("runtime/alias.txt", "keep.txt", { unixPermissions: 0o120777 });

    // Either the machine has symlink privilege (link works) or the install is
    // rejected with an explanation — never a junction standing in for a file.
    const attempt = installAppPackage({
      roots: userRoots,
      zip: await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }),
      fileName: "demo.zip",
    });
    await attempt.then(
      () => {
        expect(readFileSync(path.join(userRoots.user, "demo-app", "runtime", "alias.txt"), "utf8"))
          .toBe("kept");
      },
      (error: Error) => {
        expect(error).toBeInstanceOf(AppInstallError);
        expect(error.message).toMatch(/开发者模式或管理员权限/);
        expect(existsSync(path.join(userRoots.user, "demo-app"))).toBe(false);
      },
    );
  });

  it("rejects symlinks that could reach outside the app folder", async () => {
    const cases: [string, string][] = [
      ["absolute", "/etc/passwd"],
      ["relative", "../../outside"],
      ["drive", "C:\\Windows\\System32"],
      ["unc", "\\\\server\\share"],
    ];
    for (const [name, target] of cases) {
      const userRoots = roots();
      const zip = new JSZip();
      zip.file("app.json", JSON.stringify(MANIFEST, null, 2));
      zip.file("server.mjs", "");
      zip.file("ui/index.html", "<html></html>");
      zip.file(`runtime/${name}`, target, { unixPermissions: 0o120777 });
      const buffer = await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" });

      await expect(installAppPackage({ roots: userRoots, zip: buffer, fileName: "demo.zip" }))
        .rejects.toThrow(/符号链接/);
      expect(existsSync(path.join(userRoots.user, "demo-app"))).toBe(false);
      expect(existsSync(path.join(path.dirname(userRoots.user), "outside"))).toBe(false);
    }
  });

  it("refuses an interpreter that does not match the declared version", async () => {
    const userRoots = roots();
    // `node` is the only interpreter guaranteed to be on PATH here; declaring an
    // impossible version exercises the probe without shipping a second runtime.
    const zip = await packageWith({
      "app.json": {
        ...MANIFEST,
        runtime: { kind: "node", version: ">=99", bundled: false },
      },
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });

    const previous = process.env.CUBY_ALLOW_SYSTEM_RUNTIME;
    process.env.CUBY_ALLOW_SYSTEM_RUNTIME = "1";
    try {
      await expect(installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" }))
        .rejects.toThrow(/需要 Node\.js >=99/);
    } finally {
      if (previous === undefined) delete process.env.CUBY_ALLOW_SYSTEM_RUNTIME;
      else process.env.CUBY_ALLOW_SYSTEM_RUNTIME = previous;
    }
    expect(existsSync(path.join(userRoots.user, "demo-app"))).toBe(false);
    expect(existsSync(path.join(userRoots.user, "registry.json"))).toBe(false);
  });

  it("lets the app host pick up a freshly installed package", async () => {
    const userRoots = roots();
    const zip = await packageWith({
      "app.json": MANIFEST,
      "server.mjs": "",
      "ui/index.html": "<html></html>",
    });
    await installAppPackage({ roots: userRoots, zip, fileName: "demo.zip" });

    const manager = new AppManager({
      entries: [],
      roots: userRoots,
      registerTool: () => undefined,
      unregisterTool: () => undefined,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    await manager.initialize();
    expect(manager.summaries()).toEqual([]);

    await manager.reload();
    expect(manager.summaries().map((summary) => summary.id)).toEqual(["demo-app"]);
    expect(manager.summaries()[0]?.hasUi).toBe(true);
    await manager.stop();
  });
});
