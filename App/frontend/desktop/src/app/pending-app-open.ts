/**
 * Cross-window hand-off for "open this app conversation".
 *
 * The pet window can only push a window route target, and the window that
 * receives it has no agent connection yet, so the request parks here until the
 * app frame (which owns the connection) can honour it.
 */

export const PENDING_APP_OPEN_STORAGE_KEY = "memmy.pendingAppOpen";

export interface PendingAppOpenIntent {
  appId: string;
  chatId: string | null;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function writePendingAppOpenIntent(storage: StorageLike | undefined, intent: PendingAppOpenIntent): void {
  if (!storage) return;
  try {
    storage.setItem(PENDING_APP_OPEN_STORAGE_KEY, JSON.stringify(intent));
  } catch {
    // A full quota must not break navigation; the user simply lands on the app list.
  }
}

export function readPendingAppOpenIntent(storage: StorageLike | undefined): PendingAppOpenIntent | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(PENDING_APP_OPEN_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as { appId?: unknown; chatId?: unknown };
    if (typeof parsed.appId !== "string" || parsed.appId.length === 0) return null;
    return {
      appId: parsed.appId,
      chatId: typeof parsed.chatId === "string" && parsed.chatId.length > 0 ? parsed.chatId : null
    };
  } catch {
    return null;
  }
}

export function clearPendingAppOpenIntent(storage: StorageLike | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(PENDING_APP_OPEN_STORAGE_KEY);
  } catch {
    // Nothing to do; a stale intent is harmless because it is cleared on read.
  }
}
