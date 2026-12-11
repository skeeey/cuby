import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appLogPath, openAppLog, readAppLogTail } from "../../src/apps/app-logs.js";
import type { AppRoots } from "../../src/apps/roots.js";

function roots(): AppRoots {
  const dir = mkdtempSync(path.join(tmpdir(), "cuby-app-logs-"));
  return { bundled: null, user: path.join(dir, "apps"), data: path.join(dir, "app-data"), dev: [] };
}

describe("appLogPath", () => {
  it("keeps logs beside app-data so an upgrade cannot erase them", () => {
    const value = roots();
    const file = appLogPath(value, "example-notes");
    expect(file).toBe(path.join(path.dirname(value.data), "logs", "apps", "example-notes.log"));
  });

  it("sanitizes ids that would escape the log folder", () => {
    const value = roots();
    const file = appLogPath(value, "../../etc/passwd");
    expect(path.basename(file)).toBe(".._.._etc_passwd.log");
    expect(path.dirname(file)).toBe(path.dirname(appLogPath(value, "x")));
  });
});

describe("readAppLogTail", () => {
  it("returns an empty string when there is no log yet", async () => {
    expect(await readAppLogTail(path.join(roots().data, "missing.log"))).toBe("");
  });

  it("keeps the tail and drops the half-written first line", async () => {
    const value = roots();
    const file = appLogPath(value, "demo");
    mkdirSync(path.dirname(file), { recursive: true });
    const head = `${"x".repeat(200)}\n`;
    writeFileSync(file, `${head}Traceback (most recent call last):\nModuleNotFoundError: yaml\n`);

    const tail = await readAppLogTail(file, 60);
    expect(tail).toContain("ModuleNotFoundError: yaml");
    // The cut landed mid-line, so the leading fragment is discarded.
    expect(tail.startsWith("x")).toBe(false);
  });
});

describe("openAppLog", () => {
  it("appends instead of truncating", async () => {
    const value = roots();
    const file = appLogPath(value, "demo");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "first run\n");

    const sink = await openAppLog(file);
    sink?.end("second run\n");
    await new Promise((resolve) => sink?.on("close", resolve) ?? resolve(null));

    expect(readFileSync(file, "utf8")).toBe("first run\nsecond run\n");
  });

  it("rotates one generation when the log grows past the cap", async () => {
    const value = roots();
    const file = appLogPath(value, "demo");
    mkdirSync(path.dirname(file), { recursive: true });
    // 2 MB is the cap; a server in a crash loop would otherwise fill the disk.
    writeFileSync(file, "y".repeat(2 * 1024 * 1024 + 1));

    const sink = await openAppLog(file);
    sink?.end("");
    await new Promise((resolve) => sink?.on("close", resolve) ?? resolve(null));

    expect(statSync(`${file}.1`).size).toBeGreaterThan(2 * 1024 * 1024);
    expect(statSync(file).size).toBe(0);
  });
});
