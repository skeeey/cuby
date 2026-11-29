/** App reducer module. */
import { ASR_DEFAULT_BASE_URL, QWEN_ASR_MODEL_ID, type AgentSourceView, type AppBootstrapResponse, type ScanPreferences } from "@memmy/local-api-contracts";
import type { AppRoutePath, PreferredMode } from "../app/routes.js";
import type { InvitationToastKind } from "../app/invitation-result.js";
import type { ModelProviderConfig } from "../api/config-client.js";
import type { LegalDocumentKind } from "../legal/legal-content.js";
import type { AgentSourceScanCompletion, AgentSourceScanProgress, AppAction, EventConnectionStatus } from "./app-actions.js";
import { agentReducer, initialAgentState, type AgentAction, type AgentState } from "./agent-chat-slice.js";
import { appsReducer, initialAppsState, type AppPageError, type AppPageTarget, type AppsState } from "./apps-slice.js";
import { initialToolsState, toolsReducer, type ToolsAction, type ToolsState } from "./tools-slice.js";
import type { NavigationRequest } from "./navigation-requests.js";

/** Contract for startup state. */
export interface StartupState {
  status: "idle" | "loading" | "ready" | "error";
  message: string | null;
  eventStatus: EventConnectionStatus;
}

/** Contract for navigation state. */
export interface NavigationState {
  currentPath: AppRoutePath;
  history: AppRoutePath[];
  preferredMode: PreferredMode | null;
  pendingRequest: NavigationRequest | null;
  appPage: AppPageTarget | null;
  appPageError: AppPageError | null;
}

/** Contract for agent sources state. */
export interface AgentSourcesState {
  items: AgentSourceView[];
  isLoading: boolean;
  isScanning: boolean;
  activeScanSourceId: string | null;
  error: string | null;
  scanProgress: AgentSourceScanProgress | null;
  lastFinishedScanJobId: string | null;
  finishedScanJobIds: string[];
  recentScanCompletions: AgentSourceScanCompletion[];
  scanPreferences: ScanPreferences;
}

/** Contract for account state. */
export interface AccountState {
  /** Cloud account id; null in BYOK / signed-out mode. */
  userId: string | null;
  email: string;
  phoneNumber: string | null;
  nickname: string;
  registeredAt: string | null;
  /** Which backend issued the active session; cuberouter sessions have no memmy cloud account behind them. */
  identityProvider: "memmy_cloud" | "cuberouter";
  /** cuberouter 登录用户名（完整邮箱）；非 cuberouter 为 null。 */
  username: string | null;
  /** 所属组织名（单组织假设）；无组织为 null。 */
  organizationName: string | null;
}

/** Contract for modal state. */
export interface ModalState {
  nickname: boolean;
  scanPermission: boolean;
  improvement: boolean;
  modelConfig: boolean;
  manualSource: boolean;
}

export interface InvitationToastState {
  id: number;
  kind: InvitationToastKind;
}

/** Contract for app state. */
export interface AppState {
  startup: StartupState;
  bootstrap: AppBootstrapResponse | null;
  navigation: NavigationState;
  agentSources: AgentSourcesState;
  account: AccountState;
  modelConfig: ModelProviderConfig;
  agent: AgentState;
  modals: ModalState;
  /** Currently open bundled legal document, or null. */
  legalDocument: LegalDocumentKind | null;
  invitationToast: InvitationToastState | null;
  tools: ToolsState;
  apps: AppsState;
}

const defaultScanPreferences: ScanPreferences = {
  autoScanKnownAgents: true,
  watchFileChanges: true,
  autoInjectSkill: false
};

const defaultModelConfig: ModelProviderConfig = {
  provider: "openai",
  endpoint: "https://api.openai.com/v1",
  model: "",
  apiKey: "",
  apiKeyMasked: "",
  configured: false,
  asr: {
    // Provider.
    provider: "aliyun",
    // Endpoint.
    endpoint: ASR_DEFAULT_BASE_URL,
    // Model.
    model: QWEN_ASR_MODEL_ID,
    // Api key.
    apiKey: "",
    // Api key masked.
    apiKeyMasked: "",
    // Configured.
    configured: false
  },
  // Image gen.
  imageGen: null
};

/** Creates create initial app state. */
export function createInitialAppState(): AppState {
  return {
    startup: {
      status: "idle",
      message: null,
      eventStatus: "pending"
    },
    bootstrap: null,
    navigation: {
      currentPath: "/welcome",
      history: ["/welcome"],
      preferredMode: null,
      pendingRequest: null,
      appPage: null,
      appPageError: null
    },
    agentSources: {
      items: [],
      isLoading: false,
      isScanning: false,
      activeScanSourceId: null,
      error: null,
      scanProgress: null,
      lastFinishedScanJobId: null,
      finishedScanJobIds: [],
      recentScanCompletions: [],
      scanPreferences: defaultScanPreferences
    },
    account: {
      userId: null,
      email: "",
      phoneNumber: null,
      nickname: "",
      registeredAt: null,
      identityProvider: "memmy_cloud",
      username: null,
      organizationName: null
    },
    modelConfig: defaultModelConfig,
    agent: initialAgentState,
    modals: {
      nickname: false,
      scanPermission: false,
      improvement: false,
      modelConfig: false,
      manualSource: false
    },
    invitationToast: null,
    legalDocument: null,
    tools: initialToolsState,
    apps: initialAppsState
  };
}

/** Handles app reducer. */
export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "startup/loading":
      return {
        ...state,
        startup: { ...state.startup, status: "loading", message: null }
      };
    case "startup/error":
      return {
        ...state,
        startup: { ...state.startup, status: "error", message: action.message }
      };
    case "bootstrap/loaded":
      return {
        ...state,
        startup: { ...state.startup, status: "ready", message: null },
        bootstrap: action.bootstrap,
        navigation: {
          ...state.navigation,
          currentPath: action.initialPath,
          history: [action.initialPath],
          pendingRequest: null
        },
        agentSources: {
          ...state.agentSources,
          scanPreferences: action.bootstrap.scanPreferences
        },
        agent: agentReducer(state.agent, { type: "agent/chatViewVisibilityChanged", visible: isAgentChatViewPath(action.initialPath) })
      };
    case "events/statusChanged":
      return {
        ...state,
        startup: { ...state.startup, eventStatus: action.status }
      };
    case "navigation/changed":
      return {
        ...state,
        navigation: {
          ...state.navigation,
          currentPath: action.path,
          history: state.navigation.currentPath === action.path ? state.navigation.history : [...state.navigation.history, action.path],
          pendingRequest: null
        },
        agent: agentReducer(state.agent, { type: "agent/chatViewVisibilityChanged", visible: isAgentChatViewPath(action.path) })
      };
    case "navigation/appPageOpened":
      return {
        ...state,
        navigation: {
          ...state.navigation,
          appPage: action.target,
          appPageError: null,
          currentPath: "/apps",
          history: state.navigation.currentPath === "/apps"
            ? state.navigation.history
            : [...state.navigation.history, "/apps"],
          pendingRequest: null
        },
        agent: agentReducer(state.agent, { type: "agent/chatViewVisibilityChanged", visible: isAgentChatViewPath("/apps") })
      };
    case "navigation/appPageFailed":
      return {
        ...state,
        navigation: {
          ...state.navigation,
          appPage: null,
          appPageError: {
            appId: action.appId,
            ...(action.target ? { target: action.target } : {}),
            ...(action.chatId ? { chatId: action.chatId } : {}),
            ...(action.openPanel ? { openPanel: true } : {}),
            error: action.error
          },
          currentPath: "/apps",
          history: state.navigation.currentPath === "/apps"
            ? state.navigation.history
            : [...state.navigation.history, "/apps"],
          pendingRequest: null
        },
        agent: agentReducer(state.agent, { type: "agent/chatViewVisibilityChanged", visible: isAgentChatViewPath("/apps") })
      };
    case "navigation/appPageCleared":
      return {
        ...state,
        navigation: { ...state.navigation, appPage: null, appPageError: null }
      };
    case "navigation/appPagePanelConsumed":
      return state.navigation.appPage
        ? {
            ...state,
            navigation: {
              ...state.navigation,
              appPage: { ...state.navigation.appPage, openPanel: undefined }
            }
          }
        : state;
    case "apps/loadStarted":
    case "apps/loadFailed":
      return { ...state, apps: appsReducer(state.apps, action) };
    case "apps/loadSucceeded": {
      const apps = appsReducer(state.apps, action);
      const openAppId = state.navigation.appPage?.appId;
      // An organization switch can remove the app that is currently open. The
      // agent already refuses its tools and bridge calls; leaving the page up
      // would render a shell whose every request fails, so drop it here and let
      // the shell fall back to the app list.
      if (openAppId && !apps.items.some((item) => item.id === openAppId)) {
        return {
          ...state,
          apps,
          navigation: { ...state.navigation, appPage: null, appPageError: null }
        };
      }
      return { ...state, apps };
    }
    case "navigation/openMemoryReference":
      return {
        ...state,
        navigation: {
          ...state.navigation,
          currentPath: "/memory",
          history: state.navigation.currentPath === "/memory"
            ? state.navigation.history
            : [...state.navigation.history, "/memory"],
          pendingRequest: {
            kind: "memory-reference",
            id: action.id,
            fallbackPage: action.fallbackPage,
            requestId: action.requestId
          }
        },
        agent: agentReducer(state.agent, { type: "agent/chatViewVisibilityChanged", visible: false })
      };
    case "navigation/openToolSkill":
      return {
        ...state,
        navigation: {
          ...state.navigation,
          currentPath: "/tools",
          history: state.navigation.currentPath === "/tools"
            ? state.navigation.history
            : [...state.navigation.history, "/tools"],
          pendingRequest: {
            kind: "tool-skill",
            skillId: action.skillId,
            requestId: action.requestId
          }
        },
        agent: agentReducer(state.agent, { type: "agent/chatViewVisibilityChanged", visible: false })
      };
    case "navigation/requestHandled":
      return state.navigation.pendingRequest?.requestId === action.requestId
        ? { ...state, navigation: { ...state.navigation, pendingRequest: null } }
        : state;
    case "invitationToast/shown":
      return {
        ...state,
        invitationToast: { id: action.id, kind: action.kind }
      };
    case "invitationToast/cleared":
      return state.invitationToast?.id === action.id
        ? { ...state, invitationToast: null }
        : state;
    case "settings/updated":
      return state.bootstrap
        ? {
            ...state,
            bootstrap: {
              ...state.bootstrap,
              app: { ...state.bootstrap.app, ...action.settings }
            }
          }
        : state;
    case "privacy/updated":
      return state.bootstrap
        ? {
            ...state,
            bootstrap: {
              ...state.bootstrap,
              privacy: { ...state.bootstrap.privacy, ...action.privacy }
            }
          }
        : state;
    case "tokenUsage/updated":
      return state.bootstrap
        ? {
            ...state,
            bootstrap: {
              ...state.bootstrap,
              tokenUsage: action.tokenUsage
            }
          }
        : state;
    case "onboarding/updated":
      return state.bootstrap
        ? {
            ...state,
            bootstrap: {
              ...state.bootstrap,
              onboarding: { ...state.bootstrap.onboarding, ...action.onboarding }
            }
          }
        : state;
    case "agentSources/loading":
      return {
        ...state,
        agentSources: { ...state.agentSources, isLoading: true, error: null }
      };
    case "agentSources/loaded":
      return {
        ...state,
        agentSources: { ...state.agentSources, items: action.sources, isLoading: false, isScanning: false, activeScanSourceId: null, error: null, scanProgress: null }
      };
    case "agentSources/refreshed":
      return {
        ...state,
        agentSources: { ...state.agentSources, items: action.sources, isLoading: false, error: null }
      };
    case "agentSources/error":
      return {
        ...state,
        agentSources: { ...state.agentSources, isLoading: false, isScanning: false, activeScanSourceId: null, error: action.message, scanProgress: null }
      };
    case "agentSources/scanStarted":
      return {
        ...state,
        agentSources: { ...state.agentSources, isScanning: true, activeScanSourceId: action.sourceId, error: null, scanProgress: null }
      };
    case "agentSources/scanProgress":
      if (state.agentSources.finishedScanJobIds.includes(action.progress.jobId)) {
        return state;
      }
      if (
        state.agentSources.scanProgress?.phase === "stopped" &&
        state.agentSources.scanProgress.jobId === action.progress.jobId &&
        action.progress.phase !== "stopped"
      ) {
        return state;
      }

      return {
        ...state,
        agentSources: {
          ...state.agentSources,
          isScanning: action.progress.phase !== "stopped",
          activeScanSourceId: action.progress.sourceId,
          error: null,
          scanProgress: action.progress
        }
      };
    case "agentSources/scanCompleted":
      return {
        ...state,
        agentSources: {
          ...state.agentSources,
          isScanning: false,
          activeScanSourceId: null,
          error: null,
          scanProgress: null,
          lastFinishedScanJobId: action.scan?.jobId ?? state.agentSources.lastFinishedScanJobId,
          finishedScanJobIds: action.scan
            ? [...state.agentSources.finishedScanJobIds.filter((jobId) => jobId !== action.scan?.jobId), action.scan.jobId].slice(-20)
            : state.agentSources.finishedScanJobIds,
          recentScanCompletions: action.scan
            ? [
                ...state.agentSources.recentScanCompletions.filter((item) => item.sourceId !== action.scan?.sourceId),
                { jobId: action.scan.jobId, sourceId: action.scan.sourceId }
              ]
            : state.agentSources.recentScanCompletions
        }
      };
    case "agentSources/scanCompletionExpired":
      return {
        ...state,
        agentSources: {
          ...state.agentSources,
          recentScanCompletions: state.agentSources.recentScanCompletions.filter((item) => item.jobId !== action.jobId)
        }
      };
    case "scanPreferences/updated":
      return {
        ...state,
        agentSources: {
          ...state.agentSources,
          scanPreferences: { ...state.agentSources.scanPreferences, ...action.preferences }
        }
      };
    case "preferredMode/updated":
      return {
        ...state,
        navigation: { ...state.navigation, preferredMode: action.preferredMode }
      };
    case "account/updated":
      return {
        ...state,
        account: {
          userId: action.userId ?? state.account.userId,
          email: action.email ?? state.account.email,
          phoneNumber: Object.prototype.hasOwnProperty.call(action, "phoneNumber") ? (action.phoneNumber ?? null) : state.account.phoneNumber,
          nickname: action.nickname ?? state.account.nickname,
          registeredAt: Object.prototype.hasOwnProperty.call(action, "registeredAt") ? (action.registeredAt ?? null) : state.account.registeredAt,
          identityProvider: action.identityProvider ?? state.account.identityProvider,
          username: Object.prototype.hasOwnProperty.call(action, "username") ? (action.username ?? null) : state.account.username,
          organizationName: Object.prototype.hasOwnProperty.call(action, "organizationName") ? (action.organizationName ?? null) : state.account.organizationName
        }
      };
    case "account/cleared":
      return {
        ...state,
        account: {
          userId: null,
          email: "",
          phoneNumber: null,
          nickname: "",
          registeredAt: null,
          identityProvider: "memmy_cloud",
          username: null,
          organizationName: null
        }
      };
    case "modelConfig/updated":
      return {
        ...state,
        modelConfig: { ...state.modelConfig, ...action.config }
      };
    case "modal/changed":
      return {
        ...state,
        modals: { ...state.modals, [action.modal]: action.open }
      };
    case "legal/opened":
      return { ...state, legalDocument: action.document };
    case "legal/closed":
      return { ...state, legalDocument: null };
    default:
      if (typeof action.type === "string" && action.type.startsWith("agent/")) {
        return {
          ...state,
          agent: agentReducer(state.agent, action as AgentAction)
        };
      }
      return {
        ...state,
        tools: toolsReducer(state.tools, action as ToolsAction)
      };
  }
}

/** True when the active identity still has a memmy cloud account behind it. */
export function canUseCloudFeatures(state: Pick<AppState, "account">): boolean {
  return state.account.identityProvider !== "cuberouter";
}

function isAgentChatViewPath(path: AppRoutePath): boolean {
  return path === "/main";
}
