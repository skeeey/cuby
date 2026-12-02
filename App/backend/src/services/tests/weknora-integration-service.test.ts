import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WeKnoraCredentialState } from "../../infrastructure/app-state-store/repositories/account-session-repo.js";
import { DEFAULT_WEKNORA_BASE_URL } from "../../infrastructure/memmy-config/weknora-access.js";
import {
  createWeKnoraIntegrationService,
  type CreateWeKnoraIntegrationOptions
} from "../weknora-integration-service.js";

let tempDir: string | undefined;

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

function configFile(body = "weknora:\n  baseUrl: https://weknora.example.com\n"): string {
  tempDir ??= mkdtempSync(join(tmpdir(), "cuby-weknora-"));
  const target = join(tempDir, "config.yaml");
  writeFileSync(target, body, "utf8");
  return target;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function successBody(overrides: { mcp?: unknown; data?: Record<string, unknown> } = {}): Record<string, unknown> {
  const data: Record<string, unknown> = {
    access_token: "wk-token",
    expires_at: 4_102_444_800,
    tenant: { id: 2, name: "yeebo" },
    mcp: { endpoint_id: "ep-1", url_path: "/mcp/ep-1", token: "mcp-token" },
    ...overrides.data
  };
  if ("mcp" in overrides) data.mcp = overrides.mcp;
  return { success: true, data };
}

const STORED_CREDENTIAL: WeKnoraCredentialState = {
  baseUrl: "https://weknora.example.com",
  accessToken: "old-wk",
  accessExpiresAt: 4_102_444_800,
  tenantId: 2,
  tenantName: "yeebo",
  mcpEndpointId: "ep-1",
  mcpToken: "old-mcp"
};

function fakeCredentialRepo(
  initial: WeKnoraCredentialState | null = null,
  initialAccountUuid: string | null = "account-a"
) {
  let state = initial;
  let accountUuid = initialAccountUuid;
  return {
    getActiveAccountUuid: vi.fn(() => accountUuid),
    setActiveAccount(next: string | null) {
      accountUuid = next;
    },
    getWeKnoraCredential: vi.fn(() => state),
    setWeKnoraCredential: vi.fn((next: WeKnoraCredentialState) => {
      state = next;
    }),
    clearWeKnoraCredential: vi.fn(() => {
      state = null;
    }),
    current: () => state
  };
}

function createHarness(
  overrides: {
    config?: string;
    credential?: WeKnoraCredentialState | null;
    accountUuid?: string | null;
    env?: NodeJS.ProcessEnv;
    linkContext?: CreateWeKnoraIntegrationOptions["linkContext"];
    fetchImpl?: CreateWeKnoraIntegrationOptions["fetchImpl"];
    removeResult?: boolean;
    reloadResult?: { ok: boolean; message: string; requires_restart: boolean };
  } = {}
) {
  const configWriter = {
    patchMcpServerConfig: vi.fn(async () => undefined),
    removeMcpServerConfig: vi.fn(async () => overrides.removeResult ?? true)
  };
  const adminClient = {
    reloadMcpConfig: vi.fn(
      async () => overrides.reloadResult ?? { ok: true, message: "reloaded", requires_restart: false }
    )
  };
  const repo = fakeCredentialRepo(overrides.credential ?? null, overrides.accountUuid ?? "account-a");
  const linkContext = vi.fn(
    overrides.linkContext ??
      (async () => ({
        nodeId: "hk",
        accessToken: "cr-token",
        organizations: [{ id: "1", name: "yeebo" }]
      }))
  );
  const fetchImpl = overrides.fetchImpl ?? vi.fn(async () => jsonResponse(successBody()));
  const service = createWeKnoraIntegrationService({
    configPath: configFile(overrides.config),
    configWriter: configWriter as never,
    agentAdminClient: adminClient as never,
    accountSessionRepository: repo as never,
    env: overrides.env ?? {},
    linkContext,
    fetchImpl,
    now: () => new Date("2026-12-01T00:00:00.000Z")
  });
  return { service, configWriter, adminClient, repo, linkContext, fetchImpl };
}

describe("WeKnora integration service", () => {
  it("links and writes the MCP config", async () => {
    const harness = createHarness();

    const status = await harness.service.link();

    expect(harness.fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = harness.fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://weknora.example.com/api/v1/auth/sso/cuberouter/exchange");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      node_id: "hk",
      access_token: "cr-token",
      org_id: 1
    });
    expect(harness.repo.setWeKnoraCredential).toHaveBeenCalledWith({
      baseUrl: "https://weknora.example.com",
      accessToken: "wk-token",
      accessExpiresAt: 4_102_444_800,
      tenantId: 2,
      tenantName: "yeebo",
      mcpEndpointId: "ep-1",
      mcpToken: "mcp-token"
    });
    expect(harness.configWriter.patchMcpServerConfig).toHaveBeenCalledWith("weknora", {
      type: "streamableHttp",
      transport: "streamableHttp",
      url: "https://weknora.example.com/mcp/ep-1",
      headers: { Authorization: "Bearer mcp-token" },
      toolTimeout: 60,
      enabledTools: ["*"]
    });
    expect(harness.adminClient.reloadMcpConfig).toHaveBeenCalledTimes(1);
    expect(status).toMatchObject({
      configured: true,
      linked: true,
      organizationId: "1",
      organizationName: "yeebo",
      tenantId: 2,
      tenantName: "yeebo",
      mcpEndpointId: "ep-1"
    });
  });

  it("reuses a stored MCP token when the response omits it", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(successBody({ mcp: { endpoint_id: "ep-1", url_path: "/mcp/ep-1" } }))
    );
    const harness = createHarness({ credential: STORED_CREDENTIAL, fetchImpl });

    await harness.service.link();

    expect(harness.fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((harness.fetchImpl.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ mcp_endpoint_id: "ep-1" });
    expect(harness.configWriter.patchMcpServerConfig).toHaveBeenCalledWith(
      "weknora",
      expect.objectContaining({ headers: { Authorization: "Bearer old-mcp" } })
    );
    expect(harness.repo.setWeKnoraCredential).toHaveBeenCalledWith(
      expect.objectContaining({ mcpToken: "old-mcp" })
    );
  });

  it("rotates once when no token is available", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(successBody({ mcp: { endpoint_id: "ep-1", url_path: "/mcp/ep-1" } })))
      .mockResolvedValueOnce(jsonResponse(successBody()));
    const harness = createHarness({ fetchImpl });

    await harness.service.link();

    expect(harness.fetchImpl).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String((harness.fetchImpl.mock.calls[1] as [string, RequestInit])[1].body));
    expect(retryBody.rotate_mcp_token).toBe(true);
    expect(harness.configWriter.patchMcpServerConfig).toHaveBeenCalledWith(
      "weknora",
      expect.objectContaining({ headers: { Authorization: "Bearer mcp-token" } })
    );
  });

  it("omits org_id when the user has no organizations", async () => {
    const harness = createHarness({
      linkContext: async () => ({ nodeId: "hk", accessToken: "cr-token", organizations: [] })
    });

    const status = await harness.service.link();

    const body = JSON.parse(String((harness.fetchImpl.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body).not.toHaveProperty("org_id");
    expect(status.linked).toBe(true);
  });

  it("clears the credential and MCP config on a hard org error", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ success: false, code: "ORG_NOT_MEMBER", message: "not a member" }, 403)
    );
    const harness = createHarness({ fetchImpl });

    const status = await harness.service.link();

    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.adminClient.reloadMcpConfig).toHaveBeenCalled();
    expect(harness.configWriter.patchMcpServerConfig).not.toHaveBeenCalled();
    expect(status).toMatchObject({ linked: false, lastError: { code: "ORG_NOT_MEMBER" } });
  });

  it("keeps the old configuration on a transient error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    const harness = createHarness({ fetchImpl, credential: STORED_CREDENTIAL });

    const status = await harness.service.link();

    expect(harness.repo.clearWeKnoraCredential).not.toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).not.toHaveBeenCalled();
    expect(status.linked).toBe(false);
    expect(status.lastError?.message).toContain("network down");
  });

  it("flags a restart when the agent reload fails", async () => {
    const harness = createHarness({
      reloadResult: { ok: false, message: "agent down", requires_restart: true }
    });

    const status = await harness.service.link();

    expect(status.linked).toBe(true);
    expect(status.requiresRestart).toBe(true);
  });

  it("cleans up a previous link when the integration is disabled", async () => {
    const harness = createHarness({
      config: "weknora:\n  enabled: false\n",
      credential: STORED_CREDENTIAL,
      removeResult: true
    });

    await harness.service.startup();

    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.adminClient.reloadMcpConfig).toHaveBeenCalled();
    expect(harness.service.status()).toMatchObject({ configured: false, linked: false });
  });

  it("reports a link error when startup runs without a cuberouter login", async () => {
    const harness = createHarness({
      linkContext: async () => {
        throw Object.assign(new Error("尚未登录 cuberouter 账号"), { code: "invalid_argument" });
      }
    });

    await harness.service.startup();

    const status = harness.service.status();
    expect(status).toMatchObject({ configured: true, linked: false });
    expect(status.lastError?.message).toContain("尚未登录");
    expect(harness.repo.clearWeKnoraCredential).not.toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).not.toHaveBeenCalled();
  });

  it("shares one exchange across concurrent link calls", async () => {
    let resolveFetch: (response: Response) => void = () => undefined;
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    const harness = createHarness({ fetchImpl });

    const first = harness.service.link();
    const second = harness.service.link();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    resolveFetch(jsonResponse(successBody()));
    const [a, b] = await Promise.all([first, second]);

    expect(harness.fetchImpl).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it("clears the credential and MCP config on disconnect", async () => {
    const harness = createHarness({ credential: STORED_CREDENTIAL });

    await harness.service.disconnect();

    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalledTimes(1);
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.adminClient.reloadMcpConfig).toHaveBeenCalledTimes(1);
    expect(harness.service.status()).toMatchObject({ linked: false });
  });

  it("reports an invalid organization id without calling WeKnora", async () => {
    const harness = createHarness({
      linkContext: async () => ({
        nodeId: "hk",
        accessToken: "cr-token",
        organizations: [{ id: "not-a-number", name: "bad" }]
      })
    });

    const status = await harness.service.link();

    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(status.lastError).toMatchObject({ code: "invalid_org" });
    expect(harness.repo.clearWeKnoraCredential).not.toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).not.toHaveBeenCalled();
  });

  it("links without writing an MCP config when the response has no endpoint", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        successBody({
          mcp: undefined,
          data: {
            access_token: "wk-token",
            expires_at: 4_102_444_800,
            tenant: { id: 2, name: "yeebo" }
          }
        })
      )
    );
    const harness = createHarness({ fetchImpl });

    const status = await harness.service.link();

    expect(status).toMatchObject({ configured: true, linked: true });
    expect(status.mcpEndpointId).toBeUndefined();
    expect(harness.repo.setWeKnoraCredential).toHaveBeenCalledWith(
      expect.objectContaining({ mcpEndpointId: "", mcpToken: "" })
    );
    expect(harness.configWriter.patchMcpServerConfig).not.toHaveBeenCalled();
    expect(harness.adminClient.reloadMcpConfig).not.toHaveBeenCalled();
  });

  it("keeps the previous link and records the server code on a transient error", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { success: false, code: "CUBEROUTER_UNAVAILABLE", message: "cuberouter is unavailable" },
        502
      )
    );
    const harness = createHarness({ fetchImpl, credential: STORED_CREDENTIAL });

    const status = await harness.service.link();

    expect(harness.repo.clearWeKnoraCredential).not.toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).not.toHaveBeenCalled();
    expect(status.lastError).toMatchObject({
      code: "CUBEROUTER_UNAVAILABLE",
      message: "cuberouter is unavailable"
    });
  });

  it("cleans up when cuberouter reports the account disabled", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { success: false, code: "CUBEROUTER_USER_DISABLED", message: "cuberouter account is disabled" },
        403
      )
    );
    const harness = createHarness({ fetchImpl });

    const status = await harness.service.link();

    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.adminClient.reloadMcpConfig).toHaveBeenCalled();
    expect(harness.configWriter.patchMcpServerConfig).not.toHaveBeenCalled();
    expect(status).toMatchObject({
      linked: false,
      lastError: { code: "CUBEROUTER_USER_DISABLED" }
    });
  });

  it("classifies a hard error returned by the rotate retry", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(successBody({ mcp: { endpoint_id: "ep-1", url_path: "/mcp/ep-1" } }))
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: false, code: "ORG_NOT_MEMBER", message: "not a member" }, 403)
      );
    const harness = createHarness({ fetchImpl });

    const status = await harness.service.link();

    expect(harness.fetchImpl).toHaveBeenCalledTimes(2);
    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.adminClient.reloadMcpConfig).toHaveBeenCalled();
    expect(harness.configWriter.patchMcpServerConfig).not.toHaveBeenCalled();
    expect(status).toMatchObject({ linked: false, lastError: { code: "ORG_NOT_MEMBER" } });
  });

  it("does not reload when there was no MCP config to remove", async () => {
    const harness = createHarness({
      config: "weknora:\n  enabled: false\n",
      credential: STORED_CREDENTIAL,
      removeResult: false
    });

    await harness.service.startup();

    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.adminClient.reloadMcpConfig).not.toHaveBeenCalled();
    expect(harness.service.status()).toMatchObject({ configured: false, linked: false });
  });

  it("aborts an in-flight link on disconnect and does not repopulate the credential", async () => {
    const fetchImpl = vi.fn(
      (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        })
    );
    const harness = createHarness({ fetchImpl, credential: STORED_CREDENTIAL });

    const pending = harness.service.link();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

    await harness.service.disconnect();
    await pending;

    expect(harness.repo.setWeKnoraCredential).not.toHaveBeenCalled();
    expect(harness.configWriter.patchMcpServerConfig).not.toHaveBeenCalled();
    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalledTimes(1);
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
  });

  it("does not apply an in-flight link after another account logs in", async () => {
    let resolveFirst: (response: Response) => void = () => undefined;
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(
        jsonResponse(
          successBody({
            data: {
              access_token: "wk-b",
              mcp: { endpoint_id: "ep-b", url_path: "/mcp/ep-b", token: "mcp-b" }
            }
          })
        )
      );
    const harness = createHarness({ fetchImpl, accountUuid: "account-a" });

    const first = harness.service.link();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

    harness.repo.setActiveAccount("account-b");
    const second = harness.service.link();
    expect(second).not.toBe(first);

    resolveFirst(
      jsonResponse(
        successBody({
          data: {
            access_token: "wk-a",
            mcp: { endpoint_id: "ep-a", url_path: "/mcp/ep-a", token: "mcp-a" }
          }
        })
      )
    );
    const statusB = await second;
    await first;

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(harness.repo.setWeKnoraCredential).toHaveBeenCalledTimes(1);
    expect(harness.repo.setWeKnoraCredential).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "wk-b", mcpEndpointId: "ep-b", mcpToken: "mcp-b" })
    );
    expect(harness.configWriter.patchMcpServerConfig).toHaveBeenCalledTimes(1);
    expect(harness.configWriter.patchMcpServerConfig).toHaveBeenCalledWith(
      "weknora",
      expect.objectContaining({
        url: "https://weknora.example.com/mcp/ep-b",
        headers: { Authorization: "Bearer mcp-b" }
      })
    );
    expect(statusB).toMatchObject({ linked: true, mcpEndpointId: "ep-b" });
  });

  it("reports a configured first run when reading the credential throws", async () => {
    const harness = createHarness();
    harness.repo.getWeKnoraCredential.mockImplementation(() => {
      throw new Error("store broken");
    });

    const status = await harness.service.link();

    expect(status).toMatchObject({ configured: true, linked: false });
    expect(status.lastError?.message).toContain("store broken");
  });

  it("returns a copy of lastError from status", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    const harness = createHarness({ fetchImpl });

    await harness.service.link();
    const snapshot = harness.service.status();
    if (snapshot.lastError) snapshot.lastError.message = "mutated";

    expect(harness.service.status().lastError?.message).toContain("network down");
  });

  it("uses the default WeKnora address when nothing is configured", async () => {
    const harness = createHarness({ config: "agents:\n  defaults: {}\n" });

    const status = await harness.service.link();

    const [url] = harness.fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_WEKNORA_BASE_URL}/api/v1/auth/sso/cuberouter/exchange`);
    expect(status).toMatchObject({
      configured: true,
      linked: true,
      baseUrl: DEFAULT_WEKNORA_BASE_URL
    });
  });

  it("uses CUBY_WEKNORA_BASE_URL over the default", async () => {
    const harness = createHarness({
      config: "agents:\n  defaults: {}\n",
      env: { CUBY_WEKNORA_BASE_URL: "http://127.0.0.1:8080" }
    });

    const status = await harness.service.link();

    const [url] = harness.fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8080/api/v1/auth/sso/cuberouter/exchange");
    expect(status).toMatchObject({ baseUrl: "http://127.0.0.1:8080", linked: true });
  });

  it("prefers the YAML baseUrl over CUBY_WEKNORA_BASE_URL", async () => {
    const harness = createHarness({
      env: { CUBY_WEKNORA_BASE_URL: "http://127.0.0.1:8080" }
    });

    await harness.service.link();

    const [url] = harness.fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://weknora.example.com/api/v1/auth/sso/cuberouter/exchange");
  });

  it("keeps enabled: false above an environment base URL", async () => {
    const harness = createHarness({
      config: "weknora:\n  enabled: false\n",
      env: { CUBY_WEKNORA_BASE_URL: "http://127.0.0.1:8080" },
      credential: STORED_CREDENTIAL,
      removeResult: true
    });

    await harness.service.startup();

    expect(harness.fetchImpl).not.toHaveBeenCalled();
    expect(harness.repo.clearWeKnoraCredential).toHaveBeenCalled();
    expect(harness.configWriter.removeMcpServerConfig).toHaveBeenCalledWith("weknora");
    expect(harness.service.status()).toMatchObject({ configured: false, linked: false });
  });
});
