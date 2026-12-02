/** Automatic cuby → WeKnora linking service. */
import type { CuberouterOrganization } from "../adapters/outbound/cuberouter-client/index.js";
import type { MemmyAgentAdminClient } from "../adapters/outbound/memmy-agent-admin-client/index.js";
import type { AccountSessionRepository } from "../infrastructure/app-state-store/repositories/account-session-repo.js";
import type { MemmyConfigWriter } from "../infrastructure/memmy-config/index.js";
import { readWeKnoraSettings, type WeKnoraSettings } from "../infrastructure/memmy-config/weknora-access.js";

export interface WeKnoraIntegrationStatus {
  configured: boolean;
  linked: boolean;
  baseUrl?: string;
  organizationId?: string;
  organizationName?: string;
  tenantId?: number;
  tenantName?: string;
  mcpEndpointId?: string;
  linkedAt?: string;
  requiresRestart?: boolean;
  lastError?: { code?: string; message: string; at: string };
}

export interface WeKnoraIntegrationService {
  /** Exchange the current cuberouter session for a WeKnora link; never throws. */
  link(): Promise<WeKnoraIntegrationStatus>;
  /** The last known status (no tokens). */
  status(): WeKnoraIntegrationStatus;
  /**
   * Clears the active account's WeKnora credential and removes the MCP server; used on logout.
   * Never rejects: it invalidates the current link generation, aborts and awaits any in-flight
   * link (so a late exchange cannot repopulate the credential or MCP config), then cleans up.
   */
  disconnect(): Promise<void>;
  /** Startup path: link when configured, otherwise clean up a previous link. */
  startup(): Promise<void>;
}

export interface CreateWeKnoraIntegrationOptions {
  /** Main cuby config path (the `weknora` section lives there). */
  configPath?: string;
  configWriter: Pick<MemmyConfigWriter, "patchMcpServerConfig" | "removeMcpServerConfig">;
  agentAdminClient?: Pick<MemmyAgentAdminClient, "reloadMcpConfig">;
  accountSessionRepository: Pick<
    AccountSessionRepository,
    | "getWeKnoraCredential"
    | "setWeKnoraCredential"
    | "clearWeKnoraCredential"
    | "getActiveAccountUuid"
  >;
  linkContext: () => Promise<{
    nodeId: string;
    accessToken: string;
    organizations: CuberouterOrganization[];
  }>;
  fetchImpl?: typeof fetch;
  /** Environment consulted for `CUBY_WEKNORA_BASE_URL`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  now?: () => Date;
}

interface ExchangeData {
  access_token: string;
  expires_at: number;
  tenant: { id: number; name: string };
  mcp?: { endpoint_id: string; url_path: string; token?: string };
}

interface ExchangeResponse {
  success: boolean;
  code?: string;
  message?: string;
  data?: ExchangeData;
}

/**
 * What a link is allowed to mutate under. `generation` moves on every disconnect and
 * `accountUuid` identifies the session that started the exchange; when either no longer
 * matches, the link is stale and must not write the credential, the MCP config, or status.
 */
interface LinkToken {
  generation: number;
  accountUuid: string | null;
  controller: AbortController;
}

interface LinkRun {
  key: string;
  controller: AbortController;
  promise: Promise<WeKnoraIntegrationStatus>;
}

interface ExchangeFailure {
  hard: boolean;
  code?: string;
  message: string;
  error: Error;
}

const MCP_SERVER_NAME = "weknora";
const EXCHANGE_PATH = "/api/v1/auth/sso/cuberouter/exchange";
const EXCHANGE_TIMEOUT_MS = 10_000;
const HARD_ERROR_CODES = new Set([
  "ORG_NOT_ALLOWED",
  "ORG_NOT_MEMBER",
  "ORG_INACTIVE",
  "MCP_ENDPOINT_DISABLED",
  // WeKnora answers 403 when cuberouter reports the account itself is disabled. It can never
  // succeed, so the credential and long-lived MCP token must not be kept.
  "CUBEROUTER_USER_DISABLED"
]);

export function createWeKnoraIntegrationService(
  options: CreateWeKnoraIntegrationOptions
): WeKnoraIntegrationService {
  const log = options.log ?? (() => undefined);
  const now = () => (options.now?.() ?? new Date()).toISOString();
  let status: WeKnoraIntegrationStatus = { configured: false, linked: false };
  /** Bumped by disconnect(); links from an older generation may not mutate any state. */
  let generation = 0;
  /** All link runs, including one queued behind an aborted run, so disconnect can settle them. */
  const runs = new Set<LinkRun>();
  let lastSettings: WeKnoraSettings | null = null;

  async function loadSettings(): Promise<WeKnoraSettings> {
    return readWeKnoraSettings(options.configPath, options.env ?? process.env);
  }

  function currentAccountUuid(): string | null {
    try {
      return options.accountSessionRepository.getActiveAccountUuid();
    } catch (error) {
      log(`[weknora] failed to read the active account: ${messageOf(error)}`);
      return null;
    }
  }

  function isCurrent(token: LinkToken): boolean {
    return token.generation === generation && token.accountUuid === currentAccountUuid();
  }

  async function reloadMcp(): Promise<boolean> {
    if (!options.agentAdminClient) return false;
    try {
      const result = await options.agentAdminClient.reloadMcpConfig();
      return result.ok && !result.requires_restart;
    } catch (error) {
      log(`[weknora] MCP reload failed: ${messageOf(error)}`);
      return false;
    }
  }

  /** Clears the credential and removes the MCP server; returns requiresRestart. Never throws. */
  async function cleanup(): Promise<boolean> {
    try {
      options.accountSessionRepository.clearWeKnoraCredential();
    } catch (error) {
      log(`[weknora] failed to clear the credential: ${messageOf(error)}`);
    }
    let removed = false;
    try {
      removed = await options.configWriter.removeMcpServerConfig(MCP_SERVER_NAME);
    } catch (error) {
      log(`[weknora] failed to remove the MCP config: ${messageOf(error)}`);
    }
    if (!removed) return false;
    return !(await reloadMcp());
  }

  function setError(
    token: LinkToken,
    configured: boolean,
    baseUrl: string | undefined,
    error: unknown
  ): WeKnoraIntegrationStatus {
    const message = messageOf(error);
    const code = errorCodeOf(error);
    log(`[weknora] link failed${code ? ` (${code})` : ""}: ${message}`);
    if (!isCurrent(token)) return status;
    status = {
      configured,
      linked: false,
      ...(baseUrl ? { baseUrl } : {}),
      lastError: { ...(code ? { code } : {}), message, at: now() }
    };
    return status;
  }

  /**
   * Classifies a failed exchange response. Hard codes mean the link can never succeed for this
   * account; everything else is transient and keeps the previous credential/config. Every
   * server-supplied code (hard or not) is attached to the thrown error so `lastError.code`
   * is machine-readable.
   */
  function classifyExchangeFailure(response: ExchangeResponse): ExchangeFailure {
    const code = response.code;
    const message = response.message ?? code ?? "WeKnora exchange failed";
    return {
      hard: Boolean(code && HARD_ERROR_CODES.has(code)),
      ...(code ? { code } : {}),
      message,
      error: Object.assign(new Error(message), code ? { code } : {})
    };
  }

  /** Removes the link state after a hard denial; refuses to touch state if the link is stale. */
  async function denyLink(
    token: LinkToken,
    baseUrl: string,
    failure: ExchangeFailure
  ): Promise<WeKnoraIntegrationStatus> {
    if (!isCurrent(token)) return status;
    const requiresRestart = await cleanup();
    if (!isCurrent(token)) return status;
    status = {
      configured: true,
      linked: false,
      baseUrl,
      lastError: {
        ...(failure.code ? { code: failure.code } : {}),
        message: failure.message,
        at: now()
      },
      ...(requiresRestart ? { requiresRestart: true } : {})
    };
    log(`[weknora] link denied (${failure.code ?? "unknown"})`);
    return status;
  }

  async function exchange(
    baseUrl: string,
    body: Record<string, unknown>,
    abortSignal: AbortSignal
  ): Promise<ExchangeResponse> {
    const fetchImpl = options.fetchImpl ?? fetch;
    const signal = AbortSignal.any([abortSignal, AbortSignal.timeout(EXCHANGE_TIMEOUT_MS)]);
    const response = await fetchImpl(`${baseUrl}${EXCHANGE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal
    });
    const text = await response.text();
    try {
      return JSON.parse(text) as ExchangeResponse;
    } catch {
      throw new Error(`WeKnora exchange returned non-JSON (status ${response.status})`);
    }
  }

  async function runLink(token: LinkToken): Promise<WeKnoraIntegrationStatus> {
    let settings: WeKnoraSettings;
    try {
      settings = await loadSettings();
      lastSettings = settings;
    } catch (error) {
      return setError(token, true, undefined, error);
    }
    if (!settings.enabled || !settings.baseUrl) {
      if (!isCurrent(token)) return status;
      const requiresRestart = await cleanup();
      if (!isCurrent(token)) return status;
      status = {
        configured: false,
        linked: false,
        ...(requiresRestart ? { requiresRestart: true } : {})
      };
      return status;
    }

    let context: Awaited<ReturnType<CreateWeKnoraIntegrationOptions["linkContext"]>>;
    try {
      context = await options.linkContext();
    } catch (error) {
      return setError(token, true, settings.baseUrl, error);
    }

    let organization: CuberouterOrganization | undefined;
    let orgId: number | undefined;
    try {
      organization = context.organizations[0];
      if (organization) {
        const parsed = Number(organization.id);
        if (!Number.isSafeInteger(parsed) || parsed <= 0) {
          throw Object.assign(new Error(`invalid organization id: ${organization.id}`), {
            code: "invalid_org"
          });
        }
        orgId = parsed;
      }
    } catch (error) {
      return setError(token, true, settings.baseUrl, error);
    }

    let stored: ReturnType<AccountSessionRepository["getWeKnoraCredential"]>;
    try {
      stored = options.accountSessionRepository.getWeKnoraCredential();
    } catch (error) {
      return setError(token, true, settings.baseUrl, error);
    }
    const sameBaseUrl = stored?.baseUrl === settings.baseUrl;
    const request: Record<string, unknown> = {
      node_id: context.nodeId,
      access_token: context.accessToken,
      ...(orgId ? { org_id: orgId } : {}),
      ...(sameBaseUrl && stored?.mcpEndpointId ? { mcp_endpoint_id: stored.mcpEndpointId } : {})
    };

    try {
      const response = await exchange(settings.baseUrl, request, token.controller.signal);
      if (!response.success || !response.data) {
        const failure = classifyExchangeFailure(response);
        if (failure.hard) return denyLink(token, settings.baseUrl, failure);
        throw failure.error;
      }

      let data = response.data;
      let mcpToken = data.mcp?.token;
      if (data.mcp && !mcpToken) {
        if (sameBaseUrl && stored && stored.mcpEndpointId === data.mcp.endpoint_id && stored.mcpToken) {
          mcpToken = stored.mcpToken;
        } else {
          const retry = await exchange(
            settings.baseUrl,
            { ...request, rotate_mcp_token: true },
            token.controller.signal
          );
          if (!retry.success || !retry.data) {
            const failure = classifyExchangeFailure(retry);
            if (failure.hard) return denyLink(token, settings.baseUrl, failure);
            throw failure.error;
          }
          data = retry.data;
          mcpToken = data.mcp?.token;
          if (!mcpToken) {
            throw new Error("WeKnora did not return an MCP token");
          }
        }
      }

      if (!isCurrent(token)) return status;
      options.accountSessionRepository.setWeKnoraCredential({
        baseUrl: settings.baseUrl,
        accessToken: data.access_token,
        accessExpiresAt: data.expires_at,
        tenantId: data.tenant.id,
        tenantName: data.tenant.name,
        mcpEndpointId: data.mcp?.endpoint_id ?? "",
        mcpToken: mcpToken ?? ""
      });

      let requiresRestart = false;
      if (data.mcp && mcpToken) {
        if (!isCurrent(token)) return status;
        await options.configWriter.patchMcpServerConfig(MCP_SERVER_NAME, {
          type: "streamableHttp",
          transport: "streamableHttp",
          url: `${settings.baseUrl}${data.mcp.url_path}`,
          headers: { Authorization: `Bearer ${mcpToken}` },
          toolTimeout: 60,
          enabledTools: ["*"]
        });
        if (isCurrent(token)) {
          requiresRestart = !(await reloadMcp());
        }
      }

      if (!isCurrent(token)) return status;
      status = {
        configured: true,
        linked: true,
        baseUrl: settings.baseUrl,
        ...(organization
          ? { organizationId: organization.id, organizationName: organization.name }
          : {}),
        tenantId: data.tenant.id,
        tenantName: data.tenant.name,
        ...(data.mcp?.endpoint_id ? { mcpEndpointId: data.mcp.endpoint_id } : {}),
        linkedAt: now(),
        ...(requiresRestart ? { requiresRestart: true } : {})
      };
      const endpointSuffix = data.mcp?.endpoint_id ? ` endpoint=${data.mcp.endpoint_id}` : "";
      log(`[weknora] linked tenant=${data.tenant.id} org=${organization?.id ?? "personal"}${endpointSuffix}`);
      return status;
    } catch (error) {
      return setError(token, true, settings.baseUrl, error);
    }
  }

  /**
   * Last-resort error status. Uses the settings this service actually read rather than the
   * previous in-memory status, so a first-run exception still reports `configured: true`
   * for a valid configuration.
   */
  function lastResortError(token: LinkToken, error: unknown): WeKnoraIntegrationStatus {
    const settings = lastSettings;
    const configured = settings
      ? settings.enabled && Boolean(settings.baseUrl)
      : status.configured;
    return setError(token, configured, settings?.baseUrl ?? status.baseUrl, error);
  }

  function link(): Promise<WeKnoraIntegrationStatus> {
    const accountUuid = currentAccountUuid();
    const key = `${generation}:${accountUuid ?? ""}`;
    for (const run of runs) {
      if (run.key === key) return run.promise;
    }

    // A different account/generation supersedes anything in flight: abort it, then queue the
    // new exchange behind it so a late result from the old link cannot write after this one.
    const previous = [...runs];
    for (const run of previous) run.controller.abort();
    const token: LinkToken = { generation, accountUuid, controller: new AbortController() };
    const run: LinkRun = {
      key,
      controller: token.controller,
      promise: Promise.resolve(status)
    };
    run.promise = Promise.allSettled(previous.map((entry) => entry.promise))
      .then(() => (isCurrent(token) ? runLink(token) : status))
      .catch((error) => lastResortError(token, error))
      .finally(() => {
        runs.delete(run);
      });
    runs.add(run);
    return run.promise;
  }

  return {
    link,

    status() {
      return {
        ...status,
        ...(status.lastError ? { lastError: { ...status.lastError } } : {})
      };
    },

    async disconnect() {
      generation += 1;
      const pending = [...runs];
      for (const run of pending) run.controller.abort();
      await Promise.allSettled(pending.map((run) => run.promise));
      const requiresRestart = await cleanup();
      status = {
        configured: status.configured,
        linked: false,
        ...(requiresRestart ? { requiresRestart: true } : {})
      };
    },

    async startup() {
      await link();
    }
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCodeOf(error: unknown): string {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
}
