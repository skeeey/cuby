import type { AppPageTarget } from "../state/apps-slice.js";

export const APP_PAGE_TARGET_STORAGE_KEY = "memmy.appPageTarget";

/**
 * Per-app pointer to the chat the app page last talked in.
 *
 * The pointer is what makes "close the app, come back, keep going" work: the
 * sidebar entry has no chat of its own, so without it every visit starts a
 * fresh conversation. It is deliberately not a hard binding — a user can walk
 * into the app from another chat, and the pointer follows them there.
 */
export const APP_CHAT_SESSIONS_STORAGE_KEY = "memmy.appChatSessions";

const MAX_APP_CHAT_SESSIONS = 32;

function isAppPageTarget(value: unknown): value is AppPageTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, any>;
  return typeof record.appId === "string"
    && typeof record.bridgeChatId === "string"
    && (record.origin === "entry" || record.origin === "chat")
    && (record.chatId == null || typeof record.chatId === "string")
    && (
      record.target == null
      || record.target.kind === "standalone"
      || (record.target.kind === "project" && typeof record.target.projectId === "string")
    )
    && Boolean(record.view)
    && typeof record.view === "object"
    && !Array.isArray(record.view)
    && typeof record.view.viewId === "string";
}

export function readStoredAppPageTarget(storage: Storage | undefined): AppPageTarget | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(APP_PAGE_TARGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isAppPageTarget(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeStoredAppPageTarget(storage: Storage | undefined, target: AppPageTarget): boolean {
  if (!storage) return false;
  try {
    const { openPanel: _openPanel, ...persisted } = target;
    storage.setItem(APP_PAGE_TARGET_STORAGE_KEY, JSON.stringify(persisted));
    return true;
  } catch {
    return false;
  }
}

export function clearStoredAppPageTarget(storage: Storage | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(APP_PAGE_TARGET_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; losing the hint is non-fatal.
  }
}

function isUsableKey(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128;
}

function isUsableChatId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 256;
}

function readAppChatSessions(storage: Storage | undefined): Record<string, string> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(APP_CHAT_SESSIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const sessions: Record<string, string> = {};
    for (const [appId, chatId] of Object.entries(parsed as Record<string, unknown>)) {
      if (isUsableKey(appId) && isUsableChatId(chatId)) sessions[appId] = chatId;
    }
    return sessions;
  } catch {
    return {};
  }
}

function writeAppChatSessions(storage: Storage | undefined, sessions: Record<string, string>): boolean {
  if (!storage) return false;
  try {
    storage.setItem(APP_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
    return true;
  } catch {
    return false;
  }
}

/** Returns the chat this app page last talked in, or null when there is none. */
export function readStoredAppChatId(storage: Storage | undefined, appId: string): string | null {
  if (!isUsableKey(appId)) return null;
  return readAppChatSessions(storage)[appId] ?? null;
}

/**
 * Points the app at a chat. Re-inserted keys move to the end so the trim below
 * drops the app that has gone longest without a conversation.
 */
export function writeStoredAppChatId(
  storage: Storage | undefined,
  appId: string,
  chatId: string,
): boolean {
  if (!isUsableKey(appId) || !isUsableChatId(chatId)) return false;
  const sessions = readAppChatSessions(storage);
  delete sessions[appId];
  sessions[appId] = chatId;
  const keys = Object.keys(sessions);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_APP_CHAT_SESSIONS))) {
    delete sessions[stale];
  }
  return writeAppChatSessions(storage, sessions);
}

export function clearStoredAppChatId(storage: Storage | undefined, appId: string): void {
  if (!isUsableKey(appId)) return;
  const sessions = readAppChatSessions(storage);
  if (!(appId in sessions)) return;
  delete sessions[appId];
  writeAppChatSessions(storage, sessions);
}
