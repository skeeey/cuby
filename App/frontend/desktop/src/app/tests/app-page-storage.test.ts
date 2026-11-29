import { describe, expect, it } from "vitest";
import {
  APP_CHAT_SESSIONS_STORAGE_KEY,
  APP_PAGE_TARGET_STORAGE_KEY,
  clearStoredAppChatId,
  clearStoredAppPageTarget,
  readStoredAppChatId,
  readStoredAppPageTarget,
  writeStoredAppChatId,
  writeStoredAppPageTarget
} from "../app-page-storage.js";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => { map.clear(); },
    key: (index) => [...map.keys()][index] ?? null,
    get length() { return map.size; }
  } as Storage;
}

const target = {
  appId: "demo",
  bridgeChatId: "app-1",
  origin: "entry" as const,
  view: {
    viewId: "v1",
    appId: "demo",
    resourceUri: "ui://demo/home",
    toolName: "hello",
    title: "Demo",
    displayMode: "inline" as const,
    protocol: "mcp-apps/2026-01-26" as const,
    arguments: {},
    initialResult: { content: [] }
  }
};

describe("app page storage", () => {
  it("round-trips an app page target", () => {
    const storage = memoryStorage();
    expect(writeStoredAppPageTarget(storage, target)).toBe(true);
    expect(readStoredAppPageTarget(storage)).toEqual(target);
  });

  it("returns null for invalid JSON and clears", () => {
    const storage = memoryStorage();
    storage.setItem(APP_PAGE_TARGET_STORAGE_KEY, "{bad");
    expect(readStoredAppPageTarget(storage)).toBeNull();
    clearStoredAppPageTarget(storage);
    expect(storage.getItem(APP_PAGE_TARGET_STORAGE_KEY)).toBeNull();
  });

  it("returns null for an invalid target shape", () => {
    const storage = memoryStorage();
    storage.setItem(APP_PAGE_TARGET_STORAGE_KEY, JSON.stringify({ appId: "demo" }));
    expect(readStoredAppPageTarget(storage)).toBeNull();
  });

  it("reports quota failures without throwing", () => {
    const storage = {
      setItem: () => { throw new Error("quota"); },
      getItem: () => null,
      removeItem: () => undefined
    } as any;
    expect(writeStoredAppPageTarget(storage, target)).toBe(false);
  });
});

describe("app page storage panel intent", () => {
  it("does not persist the one-shot openPanel intent", () => {
    const storage = memoryStorage();
    writeStoredAppPageTarget(storage, { ...target, openPanel: true });
    expect(readStoredAppPageTarget(storage)?.openPanel).toBeUndefined();
  });
});

describe("app chat session pointer", () => {
  it("remembers a chat per app and keeps them apart", () => {
    const storage = memoryStorage();
    expect(readStoredAppChatId(storage, "demo")).toBeNull();
    expect(writeStoredAppChatId(storage, "demo", "chat-1")).toBe(true);
    expect(writeStoredAppChatId(storage, "notes", "chat-2")).toBe(true);
    expect(readStoredAppChatId(storage, "demo")).toBe("chat-1");
    expect(readStoredAppChatId(storage, "notes")).toBe("chat-2");

    writeStoredAppChatId(storage, "demo", "chat-3");
    expect(readStoredAppChatId(storage, "demo")).toBe("chat-3");
  });

  it("clears one pointer without touching the others", () => {
    const storage = memoryStorage();
    writeStoredAppChatId(storage, "demo", "chat-1");
    writeStoredAppChatId(storage, "notes", "chat-2");
    clearStoredAppChatId(storage, "demo");
    expect(readStoredAppChatId(storage, "demo")).toBeNull();
    expect(readStoredAppChatId(storage, "notes")).toBe("chat-2");
  });

  it("ignores empty ids and corrupted payloads", () => {
    const storage = memoryStorage();
    expect(writeStoredAppChatId(storage, "", "chat-1")).toBe(false);
    expect(writeStoredAppChatId(storage, "demo", "  ")).toBe(false);
    storage.setItem(APP_CHAT_SESSIONS_STORAGE_KEY, "[]");
    expect(readStoredAppChatId(storage, "demo")).toBeNull();
    storage.setItem(APP_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify({ demo: 42 }));
    expect(readStoredAppChatId(storage, "demo")).toBeNull();
  });

  it("drops the least recently pointed app once the map is full", () => {
    const storage = memoryStorage();
    for (let index = 0; index < 40; index += 1) {
      writeStoredAppChatId(storage, `app-${index}`, `chat-${index}`);
    }
    expect(readStoredAppChatId(storage, "app-0")).toBeNull();
    expect(readStoredAppChatId(storage, "app-39")).toBe("chat-39");
    const stored = JSON.parse(storage.getItem(APP_CHAT_SESSIONS_STORAGE_KEY) ?? "{}");
    expect(Object.keys(stored)).toHaveLength(32);
  });

  it("reports quota failures without throwing", () => {
    const storage = {
      setItem: () => { throw new Error("quota"); },
      getItem: () => null,
      removeItem: () => undefined
    } as any;
    expect(writeStoredAppChatId(storage, "demo", "chat-1")).toBe(false);
  });
});
