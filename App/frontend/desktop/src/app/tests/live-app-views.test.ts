import { describe, expect, it, vi } from "vitest";
import type { MemmyAgentWsEvent } from "../../api/memmy-agent-client.js";
import type { AgentAppView } from "../../state/agent-tool-traces.js";
import {
  findLiveAppView,
  isAppViewLive,
  liveAppViewsRevision,
  registerLiveAppView,
  resetLiveAppViews,
  routeLiveAppToolResult,
  subscribeLiveAppViews
} from "../live-app-views.js";

function view(overrides: Partial<AgentAppView> = {}): AgentAppView {
  return {
    viewId: "created-view",
    appId: "notes",
    resourceUri: "ui://notes/home",
    toolName: "add_note",
    title: "Add note",
    displayMode: "inline",
    protocol: "mcp-apps/2026-01-26",
    arguments: { text: "milk" },
    initialResult: { content: [], structuredContent: { ok: true } },
    ...overrides
  };
}

function progressEvent(input: {
  chatId?: string;
  app?: AgentAppView | null;
  phase?: string;
}): MemmyAgentWsEvent {
  return {
    event: "message",
    kind: "progress",
    ...(input.chatId ? { chat_id: input.chatId } : {}),
    tool_events: [{
      phase: input.phase ?? "end",
      call_id: "call-1",
      name: "mcp_notes_add_note",
      ...(input.app === null ? {} : { app: input.app ?? view() })
    }]
  };
}

function register(chatIds: string[], onChange = vi.fn()) {
  const unregister = registerLiveAppView({
    viewId: "mounted-view",
    appId: "notes",
    chatIds,
    onChange
  });
  return { unregister, onChange };
}

describe("live app views", () => {
  it("delivers a tool result to the mounted view, not to the view the tool created", () => {
    resetLiveAppViews();
    const { onChange } = register(["chat-1"]);

    routeLiveAppToolResult(progressEvent({ chatId: "chat-1" }));

    expect(onChange).toHaveBeenCalledWith({
      viewId: "mounted-view",
      appId: "notes",
      toolName: "add_note",
      arguments: { text: "milk" },
      result: { content: [], structuredContent: { ok: true } }
    });
  });

  it("leaves results from another chat on the card path", () => {
    resetLiveAppViews();
    const { onChange } = register(["chat-1"]);

    routeLiveAppToolResult(progressEvent({ chatId: "chat-2" }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("ignores results for a different app", () => {
    resetLiveAppViews();
    const { onChange } = register(["chat-1"]);

    routeLiveAppToolResult(progressEvent({ chatId: "chat-1", app: view({ appId: "calendar" }) }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("waits for the end phase", () => {
    resetLiveAppViews();
    const { onChange } = register(["chat-1"]);

    routeLiveAppToolResult(progressEvent({ chatId: "chat-1", phase: "start" }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("ignores events that carry no chat or no tool payload", () => {
    resetLiveAppViews();
    const { onChange } = register(["chat-1"]);

    routeLiveAppToolResult(progressEvent({}));
    routeLiveAppToolResult({ event: "message", chat_id: "chat-1", tool_events: "nope" });

    expect(onChange).not.toHaveBeenCalled();
  });

  it("falls back to the chat the frame arrived on when chat_id is absent", () => {
    resetLiveAppViews();
    const { onChange } = register(["chat-1"]);

    routeLiveAppToolResult(progressEvent({}), "chat-1");

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("stops routing once the view is gone", () => {
    resetLiveAppViews();
    const { unregister, onChange } = register(["chat-1"]);

    unregister();
    routeLiveAppToolResult(progressEvent({ chatId: "chat-1" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(isAppViewLive("notes", "chat-1")).toBe(false);
  });

  it("never matches without a chat, because no page is bound to one", () => {
    resetLiveAppViews();
    register(["chat-1"]);

    expect(findLiveAppView("notes", null)).toBeNull();
    expect(findLiveAppView("notes", "")).toBeNull();
    expect(findLiveAppView("notes", "chat-1")?.viewId).toBe("mounted-view");
  });

  it("keeps a view live for every chat it is bound to", () => {
    resetLiveAppViews();
    register(["chat-1", "chat-2"]);

    expect(isAppViewLive("notes", "chat-1")).toBe(true);
    expect(isAppViewLive("notes", "chat-2")).toBe(true);
    expect(isAppViewLive("notes", "chat-3")).toBe(false);
  });

  it("notifies subscribers on mount and unmount so cards can re-evaluate", () => {
    resetLiveAppViews();
    const listener = vi.fn();
    const unsubscribe = subscribeLiveAppViews(listener);
    const startRevision = liveAppViewsRevision();

    const { unregister } = register(["chat-1"]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(liveAppViewsRevision()).toBe(startRevision + 1);

    unregister();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    register(["chat-1"]);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
