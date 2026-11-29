import {
  MemmyAgentRequestError,
  type MemmyAgentClient,
  type MemmyAgentWebSocketConnection,
  type WebuiSessionTarget
} from "../api/memmy-agent-client.js";
import { agentActions, appsActions, createAgentOperationError, type AppAction } from "../state/app-actions.js";
import type { AgentTaskView } from "../state/agent-chat-slice.js";

export interface TaskOpenInAppRequest {
  appId: string;
  chatId: string;
  target: WebuiSessionTarget;
  openPanel: true;
}

export interface OpenTaskInAppDeps {
  client: Pick<MemmyAgentClient, "readWebuiThread"> | null;
  connection: Pick<MemmyAgentWebSocketConnection, "openApp">;
  dispatch: (action: AppAction) => void;
}

let historyRequestCounter = 0;

function nextHistoryRequestId(chatId: string): string {
  historyRequestCounter += 1;
  return `${chatId}-${historyRequestCounter}`;
}

/** Builds the apps_open request that reuses an app-origin chat. */
export function taskOpenInAppRequest(task: AgentTaskView): TaskOpenInAppRequest | null {
  if (!task.appId) return null;
  return {
    appId: task.appId,
    chatId: task.chatId,
    target: task.projectId ? { kind: "project", projectId: task.projectId } : { kind: "standalone" },
    openPanel: true
  };
}

/** Resolves the badge label: app list name, then the persisted panel label, then the id. */
export function resolveTaskAppDisplayName(
  apps: Array<{ id: string; name: string }>,
  task: AgentTaskView
): string | null {
  if (!task.appId) return null;
  return apps.find((app) => app.id === task.appId)?.name ?? task.appName ?? task.appId;
}

/**
 * Selects and hydrates the chat so the app panel can show its history and
 * receive live events through the bridge's current-chat subscription.
 */
export function loadTaskChatForPanel(
  client: Pick<MemmyAgentClient, "readWebuiThread"> | null,
  dispatch: (action: AppAction) => void,
  task: AgentTaskView
): void {
  if (!client) return;
  const requestId = nextHistoryRequestId(task.chatId);
  dispatch(agentActions.historyLoading(task.sessionKey, task.chatId, requestId));
  void client.readWebuiThread(task.sessionKey)
    .then((thread) => dispatch(agentActions.historyLoaded(thread, requestId)))
    .catch((error) => {
      if (error instanceof MemmyAgentRequestError && error.status === 404) {
        dispatch(agentActions.historyOpenMissing(task.sessionKey, task.chatId, requestId));
        return;
      }
      dispatch(agentActions.historyOpenFailed(task.chatId, requestId, createAgentOperationError({
        source: "history",
        message: error instanceof Error ? error.message : String(error),
        chatId: task.chatId
      })));
    });
}

/**
 * Decides whether a sidebar task opens in its app instead of the generic chat.
 *
 * App-owned chats are opened from the app so the page and its conversation stay
 * together. A missing app (still loading, or already deleted) cannot render the
 * page, so those fall back to chat instead of stranding the user on an error.
 */
export function shouldOpenTaskInApp(
  task: Pick<AgentTaskView, "appId">,
  apps: { status: string; items: Array<{ id: string; state: string }> }
): boolean {
  if (!task.appId) return false;
  const app = apps.items.find((item) => item.id === task.appId);
  if (app) return app.state !== "disabled";
  return apps.status !== "ready";
}

/**
 * Selects/hydrates the chat and opens the app page with the panel intent.
 * History loading is fire-and-forget: its failure must never block the open.
 *
 * @returns Whether the app page opened; callers fall back to chat on false.
 */
export async function openTaskInApp(task: AgentTaskView, deps: OpenTaskInAppDeps): Promise<boolean> {
  const request = taskOpenInAppRequest(task);
  if (!request) return false;
  loadTaskChatForPanel(deps.client, deps.dispatch, task);
  const target = await appsActions.openApp(deps.connection, deps.dispatch, request);
  return target != null;
}
