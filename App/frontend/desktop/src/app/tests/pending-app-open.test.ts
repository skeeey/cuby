import { describe, expect, it } from "vitest";
import {
  clearPendingAppOpenIntent,
  PENDING_APP_OPEN_STORAGE_KEY,
  readPendingAppOpenIntent,
  writePendingAppOpenIntent
} from "../pending-app-open.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key)
  };
}

describe("pending app open intent", () => {
  it("round-trips an app conversation", () => {
    const storage = memoryStorage();

    writePendingAppOpenIntent(storage, { appId: "example-notes", chatId: "chat-1" });

    expect(readPendingAppOpenIntent(storage)).toEqual({ appId: "example-notes", chatId: "chat-1" });
    clearPendingAppOpenIntent(storage);
    expect(readPendingAppOpenIntent(storage)).toBeNull();
  });

  it("keeps an app without a conversation", () => {
    const storage = memoryStorage();

    writePendingAppOpenIntent(storage, { appId: "example-notes", chatId: null });

    expect(readPendingAppOpenIntent(storage)).toEqual({ appId: "example-notes", chatId: null });
  });

  it("ignores corrupt or foreign payloads instead of navigating on them", () => {
    expect(readPendingAppOpenIntent(memoryStorage({ [PENDING_APP_OPEN_STORAGE_KEY]: "{" }))).toBeNull();
    expect(readPendingAppOpenIntent(memoryStorage({ [PENDING_APP_OPEN_STORAGE_KEY]: JSON.stringify({ chatId: "chat-1" }) }))).toBeNull();
    expect(readPendingAppOpenIntent(undefined)).toBeNull();
  });

  it("survives a storage that throws on read or write", () => {
    const throwing = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("denied"); }
    };

    expect(() => writePendingAppOpenIntent(throwing, { appId: "example-notes", chatId: null })).not.toThrow();
    expect(readPendingAppOpenIntent(throwing)).toBeNull();
    expect(() => clearPendingAppOpenIntent(throwing)).not.toThrow();
  });
});
