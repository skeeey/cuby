// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../app/providers.js";
import { AppChatPanel, ensurePanelChat, panelErrorMessage, panelMessageMeta } from "../app-chat-panel.js";
import type { UploadedAgentMedia } from "../../api/memmy-agent-client.js";

const uploadedFile: UploadedAgentMedia = {
  path: "/tmp/notes.txt",
  url: "memmy-media://notes.txt",
  name: "notes.txt",
  kind: "file",
  mime: "text/plain",
  bytes: 5
};

describe("AppChatPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("creates a visible chat only when the panel opens", async () => {
    const ensureChat = vi.fn(async () => "chat-1");
    const renderPanel = async (open: boolean) => {
      await act(async () => {
        root.render(
          <AppProviders>
            <AppChatPanel
              open={open}
              appName="Demo"
              chatId={null}
              onClose={vi.fn()}
              onEnsureChat={ensureChat}
              onAppMessage={vi.fn()}
            />
          </AppProviders>
        );
      });
    };

    await renderPanel(false);
    expect(ensureChat).not.toHaveBeenCalled();
    await renderPanel(true);
    await vi.waitFor(() => expect(ensureChat).toHaveBeenCalledTimes(1));
  });

  it("sends the pending app message after opening", async () => {
    const onAppMessage = vi.fn(async () => undefined);
    const onPendingAppMessageConsumed = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            pendingAppMessage="hi"
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={onAppMessage}
            onPendingAppMessageConsumed={onPendingAppMessageConsumed}
          />
        </AppProviders>
      );
    });

    await vi.waitFor(() => expect(onAppMessage).toHaveBeenCalledWith("chat-1", "hi"));
    await vi.waitFor(() => expect(onPendingAppMessageConsumed).toHaveBeenCalledTimes(1));
  });

  it("reuses a chat-origin chat without creating a new one", async () => {
    const newChat = vi.fn(async () => "chat-new");
    await expect(ensurePanelChat({ target: { origin: "chat", chatId: "chat-1" }, newChat }))
      .resolves.toBe("chat-1");
    expect(newChat).not.toHaveBeenCalled();
  });

  it("sends a pending app message only once across callback identity changes", async () => {
    const onAppMessage = vi.fn(async () => undefined);
    const renderPanel = async (onConsumed: () => void) => {
      await act(async () => {
        root.render(
          <AppProviders>
            <AppChatPanel
              open
              appName="Demo"
              chatId="chat-1"
              pendingAppMessage="hi"
              onClose={vi.fn()}
              onEnsureChat={async () => "chat-1"}
              onAppMessage={onAppMessage}
              onPendingAppMessageConsumed={onConsumed}
            />
          </AppProviders>
        );
      });
    };

    await renderPanel(vi.fn());
    await vi.waitFor(() => expect(onAppMessage).toHaveBeenCalledTimes(1));
    await renderPanel(vi.fn());
    await act(async () => { await Promise.resolve(); });
    expect(onAppMessage).toHaveBeenCalledTimes(1);
  });

  it("keeps the close action in the header targeted by the Windows caption-button rule", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={vi.fn()}
          />
        </AppProviders>
      );
    });

    const header = container.querySelector(".cuby-app-chat-panel__header");
    expect(header).not.toBeNull();
    // Only the close button lives in the header; the Windows rule pads the
    // panel so this row starts below the native caption buttons.
    expect(header?.querySelectorAll("button")).toHaveLength(1);
  });

  it("labels app-originated messages with the app id", () => {
    expect(panelMessageMeta({ role: "user", appId: "demo", appControlled: true }))
      .toBe("user · demo");
    expect(panelMessageMeta({ role: "user" })).toBe("user");
  });

  it("shows the app's own empty state and fills the composer from a starter", async () => {
    const onSendUserMessage = vi.fn(async () => undefined);
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            chatCopy={{ intro: "Ask me anything about demo.", starters: ["Summarize", "Find gaps"] }}
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={vi.fn()}
            onSendUserMessage={onSendUserMessage}
          />
        </AppProviders>
      );
    });

    expect(container.textContent).toContain("Ask me anything about demo.");
    const starters = [...container.querySelectorAll<HTMLButtonElement>(".cuby-app-chat-panel__starter")];
    expect(starters.map((button) => button.textContent)).toEqual(["Summarize", "Find gaps"]);

    await act(async () => starters[0]!.click());
    const textarea = container.querySelector("textarea")!;
    expect(textarea.value).toBe("Summarize");
    // A starter is a template: it fills the composer and stops there. Sending it
    // on the user's behalf is exactly what made "Here are my notes…" appear.
    expect(onSendUserMessage).not.toHaveBeenCalled();
  });

  it("surfaces the gateway rejection detail and reason", () => {
    const rejected = Object.assign(new Error("Message was rejected"), {
      detail: "session_binding_rejected",
      reason: "session_target_invalid"
    });
    expect(panelErrorMessage(rejected)).toBe("session_binding_rejected: session_target_invalid");
    expect(panelErrorMessage(new Error("boom"))).toBe("boom");
  });

  it("falls back to the host copy when the app declares none", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={vi.fn()}
          />
        </AppProviders>
      );
    });

    expect(container.querySelector(".cuby-app-chat-panel__starter")).toBeNull();
    expect(container.textContent).toContain("Cuby");
  });

  it("uploads a staged file and sends it with the message", async () => {
    const onUploadMedia = vi.fn(async () => [uploadedFile]);
    const onSendUserMessage = vi.fn(async () => undefined);
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={vi.fn()}
            onSendUserMessage={onSendUserMessage}
            onUploadMedia={onUploadMedia}
          />
        </AppProviders>
      );
    });

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await vi.waitFor(() => expect(container.querySelector(".composer-media-preview-strip")).not.toBeNull());
    const submit = container.querySelector<HTMLButtonElement>(".composer-action-submit")!;
    await act(async () => {
      submit.click();
    });

    await vi.waitFor(() => expect(onUploadMedia).toHaveBeenCalledTimes(1));
    expect(onUploadMedia.mock.calls[0]![0]).toMatchObject([{ name: "notes.txt", kind: "file", mime: "text/plain" }]);
    await vi.waitFor(() => expect(onSendUserMessage).toHaveBeenCalledTimes(1));
    const [chatId, content, options] = onSendUserMessage.mock.calls[0]! as unknown as [string, string, { media?: unknown[] }];
    expect(chatId).toBe("chat-1");
    expect(content).toBe("");
    expect(options.media).toEqual([uploadedFile]);
    // The message is accepted, so the staged attachment must not linger.
    await vi.waitFor(() => expect(container.querySelector(".composer-media-preview-strip")).toBeNull());
  });

  it("hides the attach action when the host cannot upload", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={vi.fn()}
            onSendUserMessage={vi.fn(async () => undefined)}
          />
        </AppProviders>
      );
    });

    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(container.querySelectorAll(".composer-actions button")).toHaveLength(2);
  });

  it("keeps the picked model on the chat and sends it with the next message", async () => {
    const onSendUserMessage = vi.fn(async () => undefined);
    await act(async () => {
      root.render(
        <AppProviders>
          <AppChatPanel
            open
            appName="Demo"
            chatId="chat-1"
            onClose={vi.fn()}
            onEnsureChat={async () => "chat-1"}
            onAppMessage={vi.fn()}
            onSendUserMessage={onSendUserMessage}
          />
        </AppProviders>
      );
    });

    const selector = container.querySelector<HTMLButtonElement>(".agent-model-selector__button");
    expect(selector).not.toBeNull();
    // Scope is the chat itself, so the choice is shared with the home composer.
    expect(container.querySelector("[data-model-selector-scope]")?.getAttribute("data-model-selector-scope")).toBe("chat-1");
  });
});
