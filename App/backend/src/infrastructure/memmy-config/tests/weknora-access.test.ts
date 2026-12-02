import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_WEKNORA_BASE_URL, readWeKnoraSettings } from "../weknora-access.js";

const roots: string[] = [];
const NO_ENV: NodeJS.ProcessEnv = {};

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
    expect(await readWeKnoraSettings(configPath, NO_ENV)).toEqual({
      baseUrl: "https://weknora.example.com",
      enabled: true
    });
  });

  it("honors enabled: false even when the environment names a base URL", async () => {
    const configPath = fixture(
      "weknora:\n  baseUrl: https://weknora.example.com\n  enabled: false\n"
    );
    expect(
      await readWeKnoraSettings(configPath, {
        CUBY_WEKNORA_BASE_URL: "https://env.example.com"
      })
    ).toEqual({
      baseUrl: "https://weknora.example.com",
      enabled: false
    });
  });

  it("uses the shipped default when the section or the file is missing", async () => {
    expect(await readWeKnoraSettings(fixture("agents:\n  defaults: {}\n"), NO_ENV)).toEqual({
      baseUrl: DEFAULT_WEKNORA_BASE_URL,
      enabled: true
    });
    expect(
      await readWeKnoraSettings(join(tmpdir(), "definitely-missing-weknora-config.yaml"), NO_ENV)
    ).toEqual({ baseUrl: DEFAULT_WEKNORA_BASE_URL, enabled: true });
  });

  it("prefers the environment over the default", async () => {
    expect(
      await readWeKnoraSettings(fixture("agents:\n  defaults: {}\n"), {
        CUBY_WEKNORA_BASE_URL: "http://127.0.0.1:8080/"
      })
    ).toEqual({ baseUrl: "http://127.0.0.1:8080", enabled: true });
  });

  it("prefers the YAML baseUrl over the environment", async () => {
    const configPath = fixture("weknora:\n  baseUrl: https://weknora.example.com\n");
    expect(
      await readWeKnoraSettings(configPath, {
        CUBY_WEKNORA_BASE_URL: "http://127.0.0.1:8080"
      })
    ).toEqual({ baseUrl: "https://weknora.example.com", enabled: true });
  });

  it("ignores an empty environment base URL", async () => {
    expect(
      await readWeKnoraSettings(fixture("agents:\n  defaults: {}\n"), {
        CUBY_WEKNORA_BASE_URL: "   "
      })
    ).toEqual({ baseUrl: DEFAULT_WEKNORA_BASE_URL, enabled: true });
  });

  it("rejects a non-http environment base URL", async () => {
    await expect(
      readWeKnoraSettings(fixture("agents:\n  defaults: {}\n"), {
        CUBY_WEKNORA_BASE_URL: "ftp://example.com"
      })
    ).rejects.toThrow(/http/);
  });

  it("falls back to the default when baseUrl is empty", async () => {
    expect(await readWeKnoraSettings(fixture("weknora:\n  enabled: true\n"), NO_ENV)).toEqual({
      baseUrl: DEFAULT_WEKNORA_BASE_URL,
      enabled: true
    });
  });

  it("honors enabled: false before validating baseUrl", async () => {
    const configPath = fixture(
      "weknora:\n  baseUrl: ftp://example.com\n  enabled: false\n"
    );
    expect(await readWeKnoraSettings(configPath, NO_ENV)).toEqual({
      baseUrl: "ftp://example.com",
      enabled: false
    });
  });

  it("reports malformed YAML instead of treating the integration as disabled", async () => {
    await expect(readWeKnoraSettings(fixture("weknora: [unterminated\n"), NO_ENV)).rejects.toThrow(
      /invalid YAML/
    );
  });

  it("reports an unreadable configuration instead of treating it as disabled", async () => {
    const root = mkdtempSync(join(tmpdir(), "memmy-weknora-unreadable-"));
    roots.push(root);
    // A directory fails with EISDIR, exercising every read failure that is not ENOENT.
    await expect(readWeKnoraSettings(root, NO_ENV)).rejects.toThrow();
  });

  it("rejects a non-http baseUrl", async () => {
    await expect(
      readWeKnoraSettings(fixture("weknora:\n  baseUrl: ftp://example.com\n"), NO_ENV)
    ).rejects.toThrow(/http/);
  });

  it("trims trailing slashes", async () => {
    expect(
      await readWeKnoraSettings(fixture("weknora:\n  baseUrl: https://example.com/\n"), NO_ENV)
    ).toEqual({
      baseUrl: "https://example.com",
      enabled: true
    });
  });
});
