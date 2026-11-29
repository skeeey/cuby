import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/i18n-provider.js";
import { zhCNMessages } from "../../i18n/messages.js";
import type { AppPageTarget } from "../../state/apps-slice.js";
import { AppPageView } from "../app-page.js";

const pageSourcePath = fileURLToPath(new URL("../app-page.tsx", import.meta.url));

const target: AppPageTarget = {
  appId: "demo",
  bridgeChatId: "app-1",
  origin: "entry" as const,
  view: {
    viewId: "v1",
    appId: "demo",
    resourceUri: "ui://demo/home",
    toolName: "hello",
    title: "Demo",
    displayMode: "inline",
    protocol: "mcp-apps/2026-01-26",
    arguments: {},
    initialResult: { content: [] }
  }
};

describe("AppPage", () => {
  it("renders the app page for an entry target without a chat page", () => {
    const html = renderToString(
      <I18nProvider>
        <AppPageView target={target} onReload={vi.fn()} />
      </I18nProvider>
    );
    expect(html).toContain("cuby-app-page");
    expect(html).not.toContain("app-frame-task-list");
  });

  it("renders an empty state without a target", () => {
    const html = renderToString(
      <I18nProvider>
        <AppPageView target={null} onReload={vi.fn()} />
      </I18nProvider>
    );
    expect(html).toContain(zhCNMessages["app.page.empty"]);
  });

  it("shares one in-flight new-chat request between panel callers", () => {
    // The panel's ensure effect can ask for a chat twice in the same tick (it
    // re-runs when this component's callbacks change, and React remounts
    // effects in development). The socket accepts one `new_chat` at a time, so
    // the second caller must join the first instead of starting another.
    const source = readFileSync(pageSourcePath, "utf8").replace(/\r\n/g, "\n");
    expect(source).toContain("if (panelChatInFlightRef.current) return panelChatInFlightRef.current;");
    expect(source).toContain("panelChatInFlightRef.current = task;");
    expect(source).toContain("if (panelChatEpochRef.current !== epoch) {");
  });
});
