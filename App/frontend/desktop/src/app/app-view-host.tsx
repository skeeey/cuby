import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentAppView } from "../state/agent-tool-traces.js";
import { appViewContainer, cubyHostContext, detectCubyLocale, detectCubyTheme, injectAppCsp, watchCubyTheme } from "./app-theme.js";
import { AppViewBridge } from "./app-view-bridge.js";
import type { AppBridgeTransport } from "./app-view-types.js";
import { AppViewFrame } from "./app-view-frame.js";
import { registerLiveAppView, type LiveAppViewUpdate } from "./live-app-views.js";

type AppFrameSize = { width: number; height: number };

/**
 * Measures the box the app actually occupies.
 *
 * A full-page app does not fill the window: the host reserves the title-bar strip
 * at the top and may dock the chat panel beside it, so reporting `window.innerWidth`
 * would overstate both edges of the frame.
 *
 * @param iframe The mounted app frame, if any.
 * @returns Rounded frame size, or null before layout.
 */
export function measureAppFrame(iframe: HTMLIFrameElement | null): AppFrameSize | null {
  if (!iframe) {
    return null;
  }

  const rect = iframe.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) {
    return null;
  }

  return { width: Math.round(rect.width), height: Math.round(rect.height) };
}

/**
 * The room an app view has, reported to the app as `containerDimensions`.
 *
 * Two layouts need measuring, not a budget. A page fills the page area, which is
 * neither the window (the host keeps the title-bar strip clear and may dock the
 * chat panel beside the frame) nor the chat budget, so it reports its own
 * measured box. A card expanded to fullscreen sits in a fixed overlay, which is
 * then the frame's offset parent, and `appViewContainer` derives its width and
 * the height left below the frame's top edge. A collapsed card keeps the fixed
 * chat budget.
 */
function hostContextFor(
  displayMode: "inline" | "fullscreen",
  layout: "inline" | "page" = "inline",
  iframe: HTMLIFrameElement | null = null,
): Record<string, unknown> {
  const page = layout === "page";
  const mode = page ? "fullscreen" : displayMode;
  const measured = page ? measureAppFrame(iframe) : null;
  const overlay = mode === "fullscreen" ? iframe?.offsetParent ?? null : null;
  return cubyHostContext({
    displayMode: mode,
    container: measured
      ?? appViewContainer({
        displayMode: mode,
        frame: iframe,
        overlayPaddingBottom: overlay
          ? Number.parseFloat(getComputedStyle(overlay).paddingBottom) || 0
          : 0,
      }),
    locale: detectCubyLocale(),
    theme: detectCubyTheme(),
  });
}

function decodeDownloadItem(item: any): { name: string; mime: string; data: Uint8Array } {
  const resource = item?.type === "resource" ? item.resource : null;
  if (!resource || typeof resource.blob !== "string") {
    throw new Error("unsupported download content");
  }
  const mime = typeof resource.mimeType === "string" ? resource.mimeType : "application/octet-stream";
  const uri = typeof resource.uri === "string" ? resource.uri : "";
  const baseName = uri ? decodeURIComponent(uri.split("/").pop() || "download") : "download";
  const binary = atob(resource.blob);
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    data[index] = binary.charCodeAt(index);
  }
  return { name: baseName, mime, data };
}

export function AppViewHost(props: {
  view: AgentAppView;
  chatId: string;
  client: AppBridgeTransport;
  layout?: "inline" | "page";
  /**
   * Chats whose tool results should update this view in place instead of adding
   * a card to their transcript. Only a page with an open chat panel sets this;
   * inline cards leave it undefined and keep the default routing.
   */
  liveChatIds?: string[];
  onOpenPage?: () => void;
  onOpenChat?: (input: { message?: string; context?: Record<string, unknown> }) => Promise<void>;
  /** Latest view snapshot the app reported through `ui/update-model-context`. */
  onModelContext?: (context: Record<string, unknown>) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<AppViewBridge | null>(null);
  const [frame, setFrame] = useState<{ html: string; view: AgentAppView } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [displayMode, setDisplayMode] = useState<"inline" | "fullscreen">("inline");
  const [height, setHeight] = useState(320);
  const displayModeRef = useRef(displayMode);
  displayModeRef.current = displayMode;
  const layout = props.layout ?? "inline";
  // A tool result can land while the app is still booting. The app drops any
  // notification it receives before `ui/initialize`, so the newest one waits.
  const appReadyRef = useRef(false);
  const pendingUpdateRef = useRef<LiveAppViewUpdate | null>(null);
  const liveChatIdsKey = (props.liveChatIds ?? []).join("|");
  // Recreated bridges tear the app down, so the handler is read through a ref
  // instead of becoming an effect dependency.
  const onModelContextRef = useRef(props.onModelContext);
  onModelContextRef.current = props.onModelContext;

  const currentHostContext = (mode: "inline" | "fullscreen"): Record<string, unknown> =>
    hostContextFor(mode, layout, iframeRef.current);

  // Same notification pair the host sends at mount: a tool result produced
  // outside this frame is still "this app's tool ran, here is the result".
  const pushLiveUpdate = useCallback((update: LiveAppViewUpdate): void => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    if (!appReadyRef.current) {
      pendingUpdateRef.current = update;
      return;
    }
    bridge.sendToolInput(update.arguments);
    bridge.sendToolResult(update.result);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFrame(null);
    setError(null);
    appReadyRef.current = false;
    pendingUpdateRef.current = null;

    (async () => {
      try {
        const resource = await props.client.readResource({
          appId: props.view.appId,
          viewId: props.view.viewId,
          uri: props.view.resourceUri,
        });
        const contents = Array.isArray(resource?.contents) ? resource.contents : [];
        const html = contents.find((item: any) => typeof item?.text === "string")?.text;
        if (typeof html !== "string") {
          throw new Error("App resource has no HTML content");
        }

        let initialResult = props.view.initialResult ?? { content: [] };
        if (props.view.resultRef) {
          const restored = await props.client.readViewResult({
            appId: props.view.appId,
            viewId: props.view.viewId,
          });
          if (restored) initialResult = restored;
        }
        if (cancelled) return;
        setFrame({ html: injectAppCsp(html, props.view.csp), view: { ...props.view, initialResult } });
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : String(loadError));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [props.view.viewId, props.view.resourceUri, props.view.resultRef, props.view.appId, props.view.initialResult, props.client, reloadKey]);

  useEffect(() => {
    if (!frame) return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    const capabilities = props.view.capabilities;
    const openLink = capabilities?.openLinks === true
      ? async (url: string) => {
          if (typeof window === "undefined" || !window.memmy?.openExternal) {
            throw new Error("open-link is unavailable");
          }
          if (typeof window.confirm === "function" && !window.confirm(`Open ${url}?`)) {
            throw new Error("open-link cancelled");
          }
          await window.memmy.openExternal(url);
        }
      : undefined;
    const downloadFile = capabilities?.downloads === true
      ? async (contents: unknown[]) => {
          if (typeof window === "undefined" || !window.memmy?.saveAppFile) {
            throw new Error("file save is unavailable");
          }
          const resolved: unknown[] = [];
          for (const item of contents) {
            if (
              item && typeof item === "object"
              && (item as any).type === "resource_link"
              && typeof (item as any).uri === "string"
            ) {
              const resource = await props.client.readResource({
                appId: props.view.appId,
                viewId: props.view.viewId,
                uri: (item as any).uri,
              });
              const resourceContents = Array.isArray(resource?.contents) ? resource.contents : [];
              for (const entry of resourceContents) {
                resolved.push({ type: "resource", resource: entry });
              }
            } else {
              resolved.push(item);
            }
          }
          for (const item of resolved) {
            await window.memmy.saveAppFile(decodeDownloadItem(item));
          }
          return {};
        }
      : undefined;
    const bridge = new AppViewBridge({
      iframe,
      view: frame.view,
      hostContext: () => currentHostContext(displayModeRef.current),
      transport: props.client,
      layout: props.layout ?? "inline",
      onOpenChat: props.onOpenChat,
      onModelContext: (context) => onModelContextRef.current?.(context),
      onDisplayModeChange: (mode) => setDisplayMode(mode),
      onSizeChange: (size) => {
        if (typeof size.height === "number" && size.height > 0) setHeight(size.height);
      },
      onInitialized: () => {
        appReadyRef.current = true;
        const pending = pendingUpdateRef.current;
        pendingUpdateRef.current = null;
        if (pending) pushLiveUpdate(pending);
      },
      onError: (message) => setError(message),
      ...(openLink ? { openLink } : {}),
      ...(downloadFile ? { downloadFile } : {}),
    });
    bridgeRef.current = bridge;
    bridge.start();
    return () => {
      bridgeRef.current = null;
      void bridge.teardown();
    };
  }, [frame, props.client, props.view.appId, props.view.viewId, props.view.capabilities, props.layout, props.onOpenChat, pushLiveUpdate]);

  // Only a mounted page whose chat panel is open claims routing. Register even
  // before the frame finishes booting so a result produced during load is kept.
  useEffect(() => {
    if (!frame) return;
    const chatIds = props.liveChatIds ?? [];
    if (!chatIds.length) return;
    return registerLiveAppView({
      viewId: props.view.viewId,
      appId: props.view.appId,
      chatIds,
      onChange: pushLiveUpdate
    });
  }, [frame, props.view.viewId, props.view.appId, liveChatIdsKey, pushLiveUpdate]);

  useEffect(() => {
    if (!frame) return;
    bridgeRef.current?.sendHostContextChanged(currentHostContext(displayMode));
  }, [displayMode, frame, props.layout]);

  useEffect(() => {
    if (!frame || displayMode !== "fullscreen") return;
    // The expanded view follows the window: tell the page when its room changes.
    const onResize = () => {
      bridgeRef.current?.sendHostContextChanged(currentHostContext("fullscreen"));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [displayMode, frame, props.layout]);

  useEffect(() => {
    if (!frame) return;
    return watchCubyTheme(() => {
      bridgeRef.current?.sendHostContextChanged(currentHostContext(displayModeRef.current));
    });
  }, [frame, props.layout]);

  // The host can resize the frame without reloading it: the user drags the
  // docked chat panel, or the window changes size. Re-publish the container so
  // the app's own layout decisions track the box it actually got.
  useEffect(() => {
    if (!frame || layout !== "page") return;
    const iframe = iframeRef.current;
    if (!iframe || typeof ResizeObserver !== "function") return;

    let lastWidth = Math.round(iframe.getBoundingClientRect().width);
    let lastHeight = Math.round(iframe.getBoundingClientRect().height);
    let scheduled = 0;

    const observer = new ResizeObserver(() => {
      if (scheduled) return;
      scheduled = requestAnimationFrame(() => {
        scheduled = 0;
        const size = measureAppFrame(iframe);
        if (!size || (size.width === lastWidth && size.height === lastHeight)) return;
        lastWidth = size.width;
        lastHeight = size.height;
        bridgeRef.current?.sendHostContextChanged(currentHostContext(displayModeRef.current));
      });
    });

    observer.observe(iframe);
    return () => {
      if (scheduled) cancelAnimationFrame(scheduled);
      observer.disconnect();
    };
  }, [frame, layout]);

  const expanded = displayMode === "fullscreen";
  const page = props.layout === "page";

  return (
    <div className={`cuby-app-view-host${page ? " cuby-app-view-host--page h-full min-h-0 w-full" : ""}`}>
      <AppViewFrame
        view={props.view}
        state={error ? "error" : frame ? "ready" : "loading"}
        error={error ?? undefined}
        onRetry={() => {
          setError(null);
          setFrame(null);
          setReloadKey((value) => value + 1);
        }}
        onToggleExpanded={page ? undefined : () => setDisplayMode(expanded ? "inline" : "fullscreen")}
        expanded={page ? false : expanded}
        variant={page ? "page" : "inline"}
        onOpenPage={page ? undefined : props.onOpenPage}
      >
        {frame ? (
          <iframe
            ref={iframeRef}
            srcDoc={frame.html}
            sandbox="allow-scripts"
            title={props.view.title}
            className="cuby-app-view__iframe"
            style={page
              ? { width: "100%", height: "100%", border: 0 }
              : { width: "100%", height, border: 0 }}
          />
        ) : null}
      </AppViewFrame>
    </div>
  );
}
