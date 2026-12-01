/** Automatic cuby → WeKnora linking service. */
import type { CuberouterOrganization } from "../adapters/outbound/cuberouter-client/index.js";
import type { MemmyAgentAdminClient } from "../adapters/outbound/memmy-agent-admin-client/index.js";
import type {
  AccountSessionRepository,
  WeKnoraCredentialState
} from "../infrastructure/app-state-store/repositories/account-session-repo.js";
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
  /** Clear the WeKnora credential and remove the MCP server; used on logout. */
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
    "getWeKnoraCredential" | "setWeKnoraCredential" | "clearWeKnoraCredential"
  >;
  linkContext: () => Promise<{
    nodeId: string;
    accessToken: string;
    organizations: CuberouterOrganization[];
  }>;
  fetchImpl?: typeof fetch;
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

const MCP_SERVER_NAME = "weknora";
const EXCHANGE_PATH = "/api/v1/auth/sso/cuberouter/exchange";
const EXCHANGE_TIMEOUT_MS = 10_000;
const HARD_ERROR_CODES = new Set([
  "ORG_NOT_ALLOWED",
  "ORG_NOT_MEMBER",
  "ORG_INACTIVE",
  "MCP_ENDPOINT_DISABLED"
]);

export function createWeKnoraIntegrationService(
  options: CreateWeKnoraIntegrationOptions
): WeKnoraIntegrationService {
  const log = options.log ?? (() => undefined);
  const now = () => (options.now?.() ?? new Date()).toISOString();
  let status: WeKnoraIntegrationStatus = { configured: false, linked: false };
  let inFlight: Promise<WeKnoraIntegrationStatus> | null = null;

  async function loadSettings(): Promise<WeKnoraSettings> {
    if (!options.configPath) return { baseUrl: null, enabled: false };
    return readWeKnoraSettings(options.configPath);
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
    configured: boolean,
    baseUrl: string | undefined,
    error: unknown
  ): WeKnoraIntegrationStatus {
    const message = messageOf(error);
    const code = errorCodeOf(error);
    status = {
      configured,
      linked: false,
      ...(baseUrl ? { baseUrl } : {}),
      lastError: { ...(code ? { code } : {}), message, at: now() }
    };
    log(`[weknora] link failed${code ? ` (${code})` : ""}: ${message}`);
    return status;
  }

  async function exchange(
    baseUrl: string,
    body: Record<string, unknown>
  ): Promise<ExchangeResponse> {
    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${baseUrl}${EXCHANGE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS)
    });
    const text = await response.text();
    try {
      return JSON.parse(text) as ExchangeResponse;
    } catch {
      throw new Error(`WeKnora exchange returned non-JSON (status ${response.status})`);
    }
  }

  async function runLink(): Promise<WeKnoraIntegrationStatus> {
    let settings: WeKnoraSettings;
    try {
      settings = await loadSettings();
    } catch (error) {
      return setError(true, undefined, error);
    }
    if (!settings.enabled || !settings.baseUrl) {
      const requiresRestart = await cleanup();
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
      return setError(true, settings.baseUrl, error);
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
      return setError(true, settings.baseUrl, error);
    }

    const stored = options.accountSessionRepository.getWeKnoraCredential();
    const sameBaseUrl = stored?.baseUrl === settings.baseUrl;
    const request: Record<string, unknown> = {
      node_id: context.nodeId,
      access_token: context.accessToken,
      ...(orgId ? { org_id: orgId } : {}),
      ...(sameBaseUrl && stored?.mcpEndpointId ? { mcp_endpoint_id: stored.mcpEndpointId } : {})
    };

    try {
      let response = await exchange(settings.baseUrl, request);
      if (!response.success || !response.data) {
        const code = response.code;
        if (code && HARD_ERROR_CODES.has(code)) {
          const requiresRestart = await cleanup();
          status = {
            configured: true,
            linked: false,
            baseUrl: settings.baseUrl,
            lastError: { code, message: response.message ?? code, at: now() },
            ...(requiresRestart ? { requiresRestart: true } : {})
          };
          log(`[weknora] link denied (${code})`);
          return status;
        }
        throw new Error(response.message ?? "WeKnora exchange failed");
      }

      let data = response.data;
      let mcpToken = data.mcp?.token;
      if (data.mcp && !mcpToken) {
        if (sameBaseUrl && stored && stored.mcpEndpointId === data.mcp.endpoint_id && stored.mcpToken) {
          mcpToken = stored.mcpToken;
        } else {
          const retry = await exchange(settings.baseUrl, { ...request, rotate_mcp_token: true });
          if (!retry.success || !retry.data) {
            throw new Error(retry.message ?? "WeKnora exchange failed");
          }
          data = retry.data;
          mcpToken = data.mcp?.token;
          if (!mcpToken) {
            throw new Error("WeKnora did not return an MCP token");
          }
        }
      }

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
        await options.configWriter.patchMcpServerConfig(MCP_SERVER_NAME, {
          type: "streamableHttp",
          transport: "streamableHttp",
          url: `${settings.baseUrl}${data.mcp.url_path}`,
          headers: { Authorization: `Bearer ${mcpToken}` },
          toolTimeout: 60,
          enabledTools: ["*"]
        });
        requiresRestart = !(await reloadMcp());
      }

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
      return setError(true, settings.baseUrl, error);
    }
  }

  function link(): Promise<WeKnoraIntegrationStatus> {
    if (inFlight) return inFlight;
    // The exchange paths handle their own failures; this is the last-resort guard that keeps
    // link() from ever rejecting (failing to read the config, a throwing repository, ...).
    inFlight = runLink()
      .catch((error) => setError(status.configured, status.baseUrl, error))
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return {
    link,

    status() {
      return { ...status };
    },

    async disconnect() {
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
