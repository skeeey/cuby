import { describe, expect, it, vi } from "vitest";
import { writeStoredAppChatId } from "../../app/app-page-storage.js";
import type { AgentAppView } from "../../state/agent-tool-traces.js";
import type { AppPageTarget } from "../../state/apps-slice.js";
import { openPanelChat, resumablePanelChat, sendPanelUserMessage } from "../app-page-chat.js";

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

const view: AgentAppView = {
  viewId: "v1",
  appId: "demo",
  resourceUri: "ui://demo/home",
  toolName: "hello",
  title: "Demo",
  displayMode: "inline",
  protocol: "mcp-apps/2026-01-26",
  arguments: {},
  initialResult: { content: [] }
};

const entryTarget: AppPageTarget = {
  appId: "demo",
  bridgeChatId: "app-1",
  origin: "entry",
  target: { kind: "project", projectId: "p1" },
  view
};

const chatTarget: AppPageTarget = {
  appId: "demo",
  bridgeChatId: "chat-1",
  origin: "chat",
  chatId: "chat-1",
  view
};

describe("app page chat helpers", () => {
  it("creates, attaches, and subscribes a new panel chat", async () => {
    const connection = {
      getReadyGeneration: () => 7,
      newChat: vi.fn(async () => ({ chatId: "chat-new", modelPreset: "desktop-openai-gpt-5" })),
      attach: vi.fn()
    };
    const ensureChatSubscription = vi.fn();
    const onNewChat = vi.fn();

    const result = await openPanelChat({
      target: entryTarget,
      connection: connection as any,
      ensureChatSubscription,
      onNewChat
    });

    expect(result).toEqual({
      chatId: "chat-new",
      isNewChat: true,
      modelPreset: "desktop-openai-gpt-5"
    });
    expect(connection.newChat).toHaveBeenCalledWith(7);
    expect(connection.attach).toHaveBeenCalledWith("chat-new");
    expect(ensureChatSubscription).toHaveBeenCalledWith("chat-new");
    expect(onNewChat).toHaveBeenCalledWith("chat-new");
  });

  it("reuses and subscribes a chat-origin chat", async () => {
    const connection = {
      getReadyGeneration: () => 7,
      newChat: vi.fn(),
      attach: vi.fn()
    };
    const ensureChatSubscription = vi.fn();
    const onNewChat = vi.fn();

    const result = await openPanelChat({
      target: chatTarget,
      connection: connection as any,
      ensureChatSubscription,
      onNewChat
    });

    expect(result).toEqual({ chatId: "chat-1", isNewChat: false });
    expect(connection.newChat).not.toHaveBeenCalled();
    expect(connection.attach).toHaveBeenCalledWith("chat-1");
    expect(ensureChatSubscription).toHaveBeenCalledWith("chat-1");
    expect(onNewChat).not.toHaveBeenCalled();
  });

  it("resumes the app's remembered chat instead of creating one", async () => {
    const connection = {
      getReadyGeneration: () => 7,
      newChat: vi.fn(),
      attach: vi.fn()
    };
    const ensureChatSubscription = vi.fn();
    const onNewChat = vi.fn();

    const result = await openPanelChat({
      target: entryTarget,
      connection: connection as any,
      ensureChatSubscription,
      onNewChat,
      resumeChatId: "chat-remembered"
    });

    expect(result).toEqual({ chatId: "chat-remembered", isNewChat: false });
    expect(connection.newChat).not.toHaveBeenCalled();
    expect(connection.attach).toHaveBeenCalledWith("chat-remembered");
    expect(ensureChatSubscription).toHaveBeenCalledWith("chat-remembered");
    expect(onNewChat).not.toHaveBeenCalled();
  });

  it("prefers the chat the page was opened from over the remembered one", async () => {
    const connection = {
      getReadyGeneration: () => 7,
      newChat: vi.fn(),
      attach: vi.fn()
    };

    const result = await openPanelChat({
      target: chatTarget,
      connection: connection as any,
      ensureChatSubscription: vi.fn(),
      onNewChat: vi.fn(),
      resumeChatId: "chat-remembered"
    });

    expect(result.chatId).toBe("chat-1");
    expect(connection.attach).toHaveBeenCalledWith("chat-1");
    expect(connection.attach).not.toHaveBeenCalledWith("chat-remembered");
  });

  it("submits user messages with a client request id and target only for a new chat", async () => {
    const submitMessage = vi.fn(async () => ({ status: "accepted" }));
    const connection = { getReadyGeneration: () => 7, submitMessage };

    const first = await sendPanelUserMessage({
      connection: connection as any,
      chatId: "chat-1",
      content: "hi",
      target: { kind: "project", projectId: "p1" },
      sendTarget: true,
      modelPreset: "desktop-openai-gpt-5"
    });
    expect(first.clientRequestId).toEqual(expect.any(String));
    expect(submitMessage).toHaveBeenLastCalledWith({
      chatId: "chat-1",
      content: "hi",
      clientRequestId: first.clientRequestId,
      target: { kind: "project", projectId: "p1" },
      modelPreset: "desktop-openai-gpt-5"
    }, 7);

    await sendPanelUserMessage({
      connection: connection as any,
      chatId: "chat-1",
      content: "again",
      target: { kind: "project", projectId: "p1" },
      sendTarget: false
    });
    expect(submitMessage.mock.calls[1][0].target).toBeUndefined();

    await sendPanelUserMessage({
      connection: connection as any,
      chatId: "chat-1",
      content: "from app",
      sendTarget: false,
      source: "mcp-app",
      appId: "demo",
      viewId: "v1",
      appControlled: true,
      appContext: { appId: "demo", name: "Demo" }
    });
    expect(submitMessage.mock.calls[2][0]).toMatchObject({
      chatId: "chat-1",
      content: "from app",
      source: "mcp-app",
      appId: "demo",
      viewId: "v1",
      appControlled: true,
      appContext: { appId: "demo", name: "Demo" }
    });
  });
});

describe("resumable app chat", () => {
  it("returns null when the app has never talked", () => {
    expect(resumablePanelChat({
      appId: "demo",
      storage: memoryStorage(),
      tasks: [{ chatId: "chat-1", sessionKey: "websocket:chat-1" }]
    })).toBeNull();
  });

  it("returns the remembered chat with its session key", () => {
    const storage = memoryStorage();
    writeStoredAppChatId(storage, "demo", "chat-1");
    expect(resumablePanelChat({
      appId: "demo",
      storage,
      tasks: [{ chatId: "chat-1", sessionKey: "websocket:chat-1" }]
    })).toEqual({ chatId: "chat-1", sessionKey: "websocket:chat-1" });
  });

  it("trusts the pointer while the task list is still empty", () => {
    const storage = memoryStorage();
    writeStoredAppChatId(storage, "demo", "chat-1");
    expect(resumablePanelChat({ appId: "demo", storage, tasks: [] }))
      .toEqual({ chatId: "chat-1", sessionKey: null });
  });

  it("drops the pointer once the task list can prove the chat is gone", () => {
    const storage = memoryStorage();
    writeStoredAppChatId(storage, "demo", "chat-deleted");
    expect(resumablePanelChat({
      appId: "demo",
      storage,
      tasks: [{ chatId: "chat-1", sessionKey: "websocket:chat-1" }]
    })).toBeNull();
    expect(resumablePanelChat({
      appId: "demo",
      storage,
      tasks: [{ chatId: "chat-1", sessionKey: "websocket:chat-1" }]
    })).toBeNull();
  });
});
