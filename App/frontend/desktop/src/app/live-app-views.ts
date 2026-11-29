/**
 * Live app views: the routing table that turns a tool result into a page update.
 *
 * A tool result normally becomes a card in the transcript. That is the right
 * outcome for a chat that has no app on screen, but the wrong one for the app
 * page plus its chat panel: the page already renders the app's state, so a card
 * is a second copy of the same data, and the page itself never updates.
 *
 * The page registers itself here while it is mounted *and* its chat panel is
 * open. From then on, a tool result produced by that chat is delivered to the
 * mounted view instead of only being rendered as a card.
 *
 * Registrations are process-local and must not be persisted: they describe what
 * is on screen right now, not what the user did before.
 */
import type { MemmyAgentWsEvent } from "../api/memmy-agent-client.js";
import { normalizeToolProgressEvents } from "../state/agent-tool-traces.js";

/** A tool result on its way to an already-mounted view. */
export type LiveAppViewUpdate = {
  /** The view receiving the update (the mounted one), not the one the tool created. */
  viewId: string;
  appId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result: { content: unknown[]; structuredContent?: unknown };
};

export type LiveAppViewRegistration = {
  viewId: string;
  appId: string;
  /** Chats wired to this view. A result from any other chat keeps its card. */
  chatIds: string[];
  onChange: (update: LiveAppViewUpdate) => void;
};

const registrations = new Map<string, LiveAppViewRegistration>();
const listeners = new Set<() => void>();
let revision = 0;

function notifyListeners(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/**
 * Registers a mounted view as the live target for its app.
 *
 * @returns An unregister function; call it on unmount or when routing stops.
 */
export function registerLiveAppView(input: LiveAppViewRegistration): () => void {
  const registration: LiveAppViewRegistration = { ...input, chatIds: [...input.chatIds] };
  registrations.set(registration.viewId, registration);
  notifyListeners();
  return () => {
    if (registrations.get(registration.viewId) !== registration) return;
    registrations.delete(registration.viewId);
    notifyListeners();
  };
}

/** Subscribes to mount/unmount changes so renderers can re-evaluate visibility. */
export function subscribeLiveAppViews(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Monotonic snapshot for `useSyncExternalStore`. */
export function liveAppViewsRevision(): number {
  return revision;
}

/**
 * Finds the mounted view that should receive a result from `chatId`.
 *
 * `chatId` is required: a view is live for a conversation, not for the app as a
 * whole. Without one there is no page the user is currently looking at, so the
 * result keeps its card.
 */
export function findLiveAppView(appId: string, chatId: string | null | undefined): LiveAppViewRegistration | null {
  if (!chatId) return null;
  for (const registration of registrations.values()) {
    if (registration.appId !== appId) continue;
    if (registration.chatIds.includes(chatId)) return registration;
  }
  return null;
}

/** Whether a chat card for this app would duplicate a view that is already on screen. */
export function isAppViewLive(appId: string, chatId: string | null | undefined): boolean {
  return findLiveAppView(appId, chatId) !== null;
}

/** Test seam: drops every registration without touching listeners. */
export function resetLiveAppViews(): void {
  registrations.clear();
  notifyListeners();
}

/**
 * Delivers every completed tool result in `event` to a matching live view.
 *
 * Side effect only: the event keeps its `app` payload so history, reloads and
 * chats without a live page still have the card. Visibility of that card is
 * decided by the renderer through {@link isAppViewLive}.
 *
 * @param fallbackChatId Chat the frame was delivered on, used when the frame
 *   omits `chat_id` the way the reducer falls back to the current chat.
 */
export function routeLiveAppToolResult(event: MemmyAgentWsEvent, fallbackChatId?: string | null): void {
  if (!Array.isArray(event.tool_events)) return;
  const chatId = (typeof event.chat_id === "string" ? event.chat_id : null) ?? fallbackChatId ?? null;
  if (!chatId) return;

  for (const frame of normalizeToolProgressEvents(event.tool_events)) {
    if (frame.phase !== "end") continue;
    const view = frame.app;
    if (!view) continue;
    const target = findLiveAppView(view.appId, chatId);
    if (!target) continue;
    target.onChange({
      viewId: target.viewId,
      appId: view.appId,
      toolName: view.toolName,
      arguments: view.arguments ?? {},
      result: view.initialResult ?? { content: [] }
    });
  }
}
