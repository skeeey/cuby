import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/i18n-provider.js";
import type { AgentAppView } from "../../state/agent-tool-traces.js";
import { AppViewHost, measureAppFrame } from "../app-view-host.js";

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

const client = {
  callTool: vi.fn(),
  readResource: vi.fn(),
  sendMessage: vi.fn(),
  readViewResult: vi.fn()
};

describe("measureAppFrame", () => {
  it("reports the frame box instead of the window box", () => {
    const iframe = {
      getBoundingClientRect: () => ({ width: 1006.4, height: 654.6 })
    } as unknown as HTMLIFrameElement;

    expect(measureAppFrame(iframe)).toEqual({ width: 1006, height: 655 });
  });

  it("reports nothing before the frame has a box", () => {
    expect(measureAppFrame(null)).toBeNull();
    const collapsed = {
      getBoundingClientRect: () => ({ width: 0, height: 0 })
    } as unknown as HTMLIFrameElement;

    expect(measureAppFrame(collapsed)).toBeNull();
  });
});

describe("AppViewHost page layout", () => {
  it("fills the container and omits the inline card header", () => {
    const html = renderToString(
      <I18nProvider>
        <AppViewHost view={view} chatId="chat-1" client={client} layout="page" />
      </I18nProvider>
    );
    expect(html).toContain("cuby-app-view-host--page");
    expect(html).not.toContain("cuby-app-view-frame__header");
  });
});
