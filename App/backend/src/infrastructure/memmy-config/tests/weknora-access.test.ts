import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readWeKnoraSettings } from "../weknora-access.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(body: string): string {
  const root = mkdtempSync(join(tmpdir(), "memmy-weknora-"));
  roots.push(root);
  const configPath = join(root, "config.yaml");
  writeFileSync(configPath, body, "utf8");
  return configPath;
}

describe("weknora config section", () => {
  it("reads a valid section", async () => {
    const configPath = fixture("weknora:\n  baseUrl: https://weknora.example.com\n");
    expect(await readWeKnoraSettings(configPath)).toEqual({
      baseUrl: "https://weknora.example.com",
      enabled: true
    });
  });

  it("honors enabled: false", async () => {
    const configPath = fixture(
      "weknora:\n  baseUrl: https://weknora.example.com\n  enabled: false\n"
    );
    expect(await readWeKnoraSettings(configPath)).toEqual({
      baseUrl: "https://weknora.example.com",
      enabled: false
    });
  });

  it("returns disabled when the section or file is missing", async () => {
    expect(await readWeKnoraSettings(fixture("agents:\n  defaults: {}\n"))).toEqual({
      baseUrl: null,
      enabled: false
    });
    expect(
      await readWeKnoraSettings(join(tmpdir(), "definitely-missing-weknora-config.yaml"))
    ).toEqual({ baseUrl: null, enabled: false });
  });

  it("treats an empty baseUrl as disabled", async () => {
    expect(await readWeKnoraSettings(fixture("weknora:\n  enabled: true\n"))).toEqual({
      baseUrl: null,
      enabled: false
    });
  });

  it("honors enabled: false before validating baseUrl", async () => {
    const configPath = fixture(
      "weknora:\n  baseUrl: ftp://example.com\n  enabled: false\n"
    );
    expect(await readWeKnoraSettings(configPath)).toEqual({
      baseUrl: "ftp://example.com",
      enabled: false
    });
  });

  it("reports malformed YAML instead of treating the integration as disabled", async () => {
    await expect(readWeKnoraSettings(fixture("weknora: [unterminated\n"))).rejects.toThrow(
      /invalid YAML/
    );
  });

  it("reports an unreadable configuration instead of treating it as disabled", async () => {
    const root = mkdtempSync(join(tmpdir(), "memmy-weknora-unreadable-"));
    roots.push(root);
    // A directory fails with EISDIR, exercising every read failure that is not ENOENT.
    await expect(readWeKnoraSettings(root)).rejects.toThrow();
  });

  it("rejects a non-http baseUrl", async () => {
    await expect(readWeKnoraSettings(fixture("weknora:\n  baseUrl: ftp://example.com\n"))).rejects.toThrow(
      /http/
    );
  });

  it("trims trailing slashes", async () => {
    expect(await readWeKnoraSettings(fixture("weknora:\n  baseUrl: https://example.com/\n"))).toEqual({
      baseUrl: "https://example.com",
      enabled: true
    });
  });
});
