import type { MemmyAgentMediaInput, MemmyAgentWebSocketConnection, WebuiSessionTarget } from "../api/memmy-agent-client.js";
import { clearStoredAppChatId, readStoredAppChatId } from "../app/app-page-storage.js";
import type { AppPageTarget } from "../state/apps-slice.js";

/** A chat the app page can reopen, plus the session key needed to load it. */
export type PanelChatResume = { chatId: string; sessionKey: string | null };

/**
 * Resolves the app's remembered chat, if it is still worth reopening.
 *
 * A pointer whose chat is gone would leave the panel permanently empty, so it
 * is dropped as soon as the task list can prove the chat no longer exists. An
 * empty task list means "not loaded yet", not "no chats" — the pointer is
 * trusted in that case and a failed hydrate is the fallback.
 */
export function resumablePanelChat(input: {
  appId: string;
  storage: Storage | undefined;
  tasks: Array<{ chatId: string; sessionKey: string }>;
}): PanelChatResume | null {
  const chatId = readStoredAppChatId(input.storage, input.appId);
  if (!chatId) return null;
  const task = input.tasks.find((candidate) => candidate.chatId === chatId);
  if (task) return { chatId, sessionKey: task.sessionKey };
  if (!input.tasks.length) return { chatId, sessionKey: null };
  clearStoredAppChatId(input.storage, input.appId);
  return null;
}

export async function openPanelChat(input: {
  target: AppPageTarget;
  connection: Pick<MemmyAgentWebSocketConnection, "getReadyGeneration" | "newChat" | "attach">;
  ensureChatSubscription: (chatId: string) => void;
  onNewChat: (chatId: string) => void;
  /** The app's remembered chat; only consulted when the page was not opened from a chat. */
  resumeChatId?: string | null;
}): Promise<{ chatId: string; isNewChat: boolean; modelPreset?: string }> {
  if (input.target.origin === "chat" && input.target.chatId) {
    input.connection.attach(input.target.chatId);
    input.ensureChatSubscription(input.target.chatId);
    return { chatId: input.target.chatId, isNewChat: false };
  }
  const resumeChatId = input.resumeChatId?.trim();
  if (resumeChatId) {
    input.connection.attach(resumeChatId);
    input.ensureChatSubscription(resumeChatId);
    return { chatId: resumeChatId, isNewChat: false };
  }
  const generation = input.connection.getReadyGeneration();
  if (generation === null) {
    throw new Error("Agent gateway is not ready");
  }
  const created = await input.connection.newChat(generation);
  input.connection.attach(created.chatId);
  input.ensureChatSubscription(created.chatId);
  input.onNewChat(created.chatId);
  return {
    chatId: created.chatId,
    isNewChat: true,
    ...(created.modelPreset ? { modelPreset: created.modelPreset } : {})
  };
}

export async function sendPanelUserMessage(input: {
  connection: Pick<MemmyAgentWebSocketConnection, "getReadyGeneration" | "submitMessage">;
  chatId: string;
  content: string;
  target?: WebuiSessionTarget;
  sendTarget: boolean;
  modelPreset?: string | null;
  media?: MemmyAgentMediaInput[];
  /** Reused so the panel can tie the model commit to the exact submission. */
  clientRequestId?: string;
  source?: "mcp-app";
  appId?: string;
  viewId?: string;
  appControlled?: boolean;
  appContext?: {
    appId: string;
    name?: string;
    viewId?: string;
    view?: Record<string, unknown>;
  };
}): Promise<{ clientRequestId: string }> {
  const generation = input.connection.getReadyGeneration();
  if (generation === null) {
    throw new Error("Agent gateway is not ready");
  }
  const clientRequestId = input.clientRequestId ?? crypto.randomUUID();
  await input.connection.submitMessage({
    chatId: input.chatId,
    content: input.content,
    clientRequestId,
    ...(input.sendTarget && input.target ? { target: input.target } : {}),
    ...(input.modelPreset ? { modelPreset: input.modelPreset } : {}),
    ...(input.media?.length ? { media: input.media } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.appId ? { appId: input.appId } : {}),
    ...(input.viewId ? { viewId: input.viewId } : {}),
    ...(input.appControlled ? { appControlled: true } : {}),
    ...(input.appContext ? { appContext: input.appContext } : {})
  }, generation);
  return { clientRequestId };
}
