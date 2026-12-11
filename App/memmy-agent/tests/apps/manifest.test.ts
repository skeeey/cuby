import { describe, expect, it } from "vitest";
import { AppManifestError, parseAppManifest } from "@memmy/local-api-contracts";

const valid = {
  schemaVersion: 1,
  id: "financebuddy",
  name: "FinanceBuddy",
  version: "0.5.1",
  engines: { cuby: ">=2.1.0" },
  server: {
    scope: "session",
    transport: "stdio",
    command: { "linux-x64": "runtime/linux-x64/bin/python3" },
    args: ["server/main.py", "--config", "${APP_DATA}/config.json"],
    cwd: "${APP_ROOT}",
    env: { FINANCEBUDDY_WORKSPACE: "${APP_DATA}/workspace" }
  },
  ui: {
    resources: [{ uri: "ui://financebuddy/reader", entry: "ui/dist/index.html" }],
    defaultResourceUri: "ui://financebuddy/reader",
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [] }
  },
  capabilities: {
    appToolCalls: ["read_consistency_review"],
    appMessages: "allow",
    workspace: "none"
  }
};

describe("parseAppManifest", () => {
  it("accepts a valid manifest", () => {
    const parsed = parseAppManifest(valid);
    expect(parsed.id).toBe("financebuddy");
    expect(parsed.server.scope).toBe("session");
  });

  it("accepts chat copy for the panel's empty state", () => {
    const parsed = parseAppManifest({
      ...valid,
      chat: { intro: "Ask me about your notes.", starters: ["Summarize these notes"] },
    });
    expect(parsed.chat?.intro).toBe("Ask me about your notes.");
    expect(parsed.chat?.starters).toEqual(["Summarize these notes"]);
  });

  it("rejects chat copy that would not fit the panel", () => {
    expect(() => parseAppManifest({ ...valid, chat: { intro: "x".repeat(201) } }))
      .toThrow(AppManifestError);
    expect(() => parseAppManifest({ ...valid, chat: { starters: ["a", "b", "c", "d", "e"] } }))
      .toThrow(AppManifestError);
    expect(() => parseAppManifest({ ...valid, chat: { starters: ["x".repeat(81)] } }))
      .toThrow(AppManifestError);
    // Unknown keys stay loud: this object is read by the panel, not by the model.
    expect(() => parseAppManifest({ ...valid, chat: { prompt: "hi" } }))
      .toThrow(AppManifestError);
  });

  it("rejects an unknown placeholder", () => {
    expect(() => parseAppManifest({
      ...valid,
      server: { ...valid.server, args: ["${SECRET_DIR}/x"] }
    })).toThrow(AppManifestError);
  });

  it("rejects SESSION_WORKSPACE without session scope", () => {
    expect(() => parseAppManifest({
      ...valid,
      server: { ...valid.server, scope: "global", args: ["${SESSION_WORKSPACE}"] }
    })).toThrow(AppManifestError);
  });

  it("rejects duplicate UI resource URIs", () => {
    expect(() => parseAppManifest({
      ...valid,
      ui: { resources: [
        { uri: "ui://a/x", entry: "a.html" },
        { uri: "ui://a/x", entry: "b.html" }
      ] }
    })).toThrow(AppManifestError);
  });

  it("rejects plaintext secrets in server.env", () => {
    expect(() => parseAppManifest({
      ...valid,
      server: { ...valid.server, env: { API_KEY: "sk-live-1234567890" } }
    })).toThrow(AppManifestError);
  });

  it("accepts an install-time setup hook", () => {
    const parsed = parseAppManifest({
      ...valid,
      setup: {
        command: { "linux-x64": "runtime/linux-x64/bin/python3" },
        args: ["-B", "setup.py", "--root", "${APP_ROOT}"],
        cwd: "${APP_ROOT}",
        env: { PIP_CACHE_DIR: "${APP_ROOT}/.cache" },
        timeout: 600,
      },
    });
    expect(parsed.setup?.args).toEqual(["-B", "setup.py", "--root", "${APP_ROOT}"]);
    expect(parsed.setup?.timeout).toBe(600);
  });

  it("rejects setup placeholders that only exist after an identity is known", () => {
    expect(() => parseAppManifest({
      ...valid,
      setup: { command: "python3", args: ["${APP_DATA}/config.json"] },
    })).toThrow(/APP_DATA/);
    expect(() => parseAppManifest({
      ...valid,
      setup: { command: "python3", args: ["${SESSION_WORKSPACE}/x"] },
    })).toThrow(AppManifestError);
  });

  it("rejects plaintext secrets in setup.env", () => {
    expect(() => parseAppManifest({
      ...valid,
      setup: { command: "python3", env: { TOKEN: "xoxb-123456789012" } },
    })).toThrow(AppManifestError);
  });

  it("rejects a setup hook with unknown keys", () => {
    expect(() => parseAppManifest({
      ...valid,
      setup: { command: "python3", runOnStart: true },
    })).toThrow(AppManifestError);
  });
});
