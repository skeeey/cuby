import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { MemmyAgentMessageRejectedError, type WebuiSessionTarget } from "../api/memmy-agent-client.js";
import {
  hydrateAgentThreadInBackground,
  useOptionalAgentRuntimeBridge
} from "../app/agent-runtime-bridge.js";
import {
  clearStoredAppPageTarget,
  readStoredAppPageTarget,
  writeStoredAppChatId,
  writeStoredAppPageTarget
} from "../app/app-page-storage.js";
import { createAppBridgeTransport } from "../app/app-view-client.js";
import { AppViewHost } from "../app/app-view-host.js";
import { useOptionalApiClients } from "../app/providers.js";
import { useTranslation } from "../i18n/use-translation.js";
import { agentActions, appActions, appsActions } from "../state/app-actions.js";
import type { AppPageError, AppPageTarget } from "../state/apps-slice.js";
import { useAppState } from "../state/app-state.js";
import { AppChatPanel, type AppChatPanelSendOptions } from "./app-chat-panel.js";
import { openPanelChat, resumablePanelChat, sendPanelUserMessage } from "./app-page-chat.js";
import { SidebarResizeHandle, useResizableSidebar } from "./sidebar-resize.js";
import { AppFrame } from "./app-frame.js";

export interface AppPageViewProps {
  target: AppPageTarget | null;
  onReload: () => void;
  children?: ReactNode;
  /** Docked host UI (the app chat panel) rendered beside, never over, the page. */
  aside?: ReactNode;
}

export function AppPageView(props: AppPageViewProps) {
  const { t } = useTranslation();
  if (!props.target) {
    return (
      <div className="cuby-app-page cuby-app-page--empty flex h-full items-center justify-center text-sm text-text-ink/55">
        {t("app.page.empty")}
      </div>
    );
  }
  return (
    <div className="cuby-app-page flex h-full min-h-0 w-full">
      <div className="cuby-app-page__main relative min-h-0 min-w-0 flex-1">
        <div className="cuby-app-page__reload absolute right-3 top-3 z-10 flex items-center gap-1">
          <button
            type="button"
            aria-label={t("app.page.reload")}
            title={t("app.page.reload")}
            onClick={props.onReload}
            className="inline-flex h-7 w-7 items-center justify-center rounded-btn bg-background-paper/90 text-text-ink/55 shadow-sm hover:bg-canvas-oat"
          >
            <RotateCw size={14} />
          </button>
        </div>
        <div className="cuby-app-page__content h-full min-h-0">{props.children}</div>
      </div>
      {props.aside ?? null}
    </div>
  );
}

export function panelOpenForTarget(target: AppPageTarget | null): boolean {
  return target?.openPanel === true;
}

export function canRestoreAppPageTarget(target: AppPageTarget | null, pageError: AppPageError | null): boolean {
  return target == null && pageError == null;
}

export function AppPage() {
  const { state, dispatch } = useAppState();
  const { t } = useTranslation();
  const bridge = useOptionalAgentRuntimeBridge();
  const target = state.navigation.appPage;
  const pageError = state.navigation.appPageError;
  const [reloadKey, setReloadKey] = useState(0);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelChatId, setPanelChatId] = useState<string | null>(null);
  const [pendingAppMessage, setPendingAppMessage] = useState<string | null>(null);
  const panelChatNeedsTargetRef = useRef(false);
  const panelChatModelPresetRef = useRef<string | null>(null);
  // What the app says the user is looking at right now (`ui/update-model-context`).
  const modelContextRef = useRef<Record<string, unknown> | null>(null);
  // One-shot context attached to a `ui/open-chat` / `ui/message` request.
  const pendingAppContextRef = useRef<Record<string, unknown> | null>(null);
  // Opening the panel can ask for a chat more than once (its ensure effect
  // re-runs whenever this component's callbacks change, and a pending app
  // message may ask too). The socket allows one `new_chat` at a time and
  // rejects the second with "already in flight", so callers share one promise.
  const panelChatInFlightRef = useRef<Promise<string> | null>(null);
  // Bumped whenever the open view changes, so a chat created for the previous
  // view is not written into the panel that replaced it.
  const panelChatEpochRef = useRef(0);
  const panelResize = useResizableSidebar({
    storageKey: "memmy.appChatPanel.width",
    defaultWidth: 420,
    minWidth: 260,
    maxWidth: 900,
    invert: true
  });
  const connection = bridge?.connection ?? null;
  const agentClient = useOptionalApiClients().clients?.memmyAgent ?? null;
  const storage = typeof window === "undefined" ? undefined : window.sessionStorage;
  const client = useMemo(
    () => (target && connection ? createAppBridgeTransport(connection, target.bridgeChatId) : null),
    [target, connection]
  );

  useEffect(() => {
    setPanelOpen(panelOpenForTarget(target));
    setPanelChatId(null);
    setPendingAppMessage(null);
    panelChatNeedsTargetRef.current = false;
    panelChatModelPresetRef.current = null;
    // A new view has a different snapshot; keeping the old one would describe a
    // screen the app no longer shows.
    modelContextRef.current = null;
    pendingAppContextRef.current = null;
    // A chat being created for the previous view must not land in this one.
    panelChatEpochRef.current += 1;
    panelChatInFlightRef.current = null;
    if (target?.openPanel) dispatch(appActions.consumeAppPageOpenPanel());
    // Only a new view resets the panel; consuming the intent must not re-run this.
  }, [target?.view.viewId]);

  useEffect(() => {
    if (!target || state.apps.status !== "ready") return;
    const summary = state.apps.items.find((app) => app.id === target.appId);
    if (!summary || summary.state === "disabled") {
      clearStoredAppPageTarget(storage);
      dispatch(appActions.clearAppPage());
    }
  }, [target, state.apps, dispatch, storage]);

  const restoredTargetRef = useRef<AppPageTarget | null>(null);
  useEffect(() => {
    if (target) {
      writeStoredAppPageTarget(storage, target);
      return;
    }
    if (!canRestoreAppPageTarget(target, pageError)) return;
    if (!restoredTargetRef.current) {
      restoredTargetRef.current = readStoredAppPageTarget(storage);
    }
    const stored = restoredTargetRef.current;
    if (!stored) return;
    if (stored.origin === "chat") {
      restoredTargetRef.current = null;
      dispatch(appActions.openAppPage(stored));
      return;
    }
    if (!connection) return;
    restoredTargetRef.current = null;
    void appsActions.openApp(connection, dispatch, {
      appId: stored.appId,
      target: stored.target ?? { kind: "standalone" }
    });
  }, [target, pageError, connection, dispatch, storage]);

  useEffect(() => {
    if (!target || !connection) return;
    connection.attach(target.bridgeChatId);
  }, [target?.bridgeChatId, connection]);

  const reload = useCallback(() => {
    if (!target) return;
    if (target.origin === "chat") {
      setReloadKey((value) => value + 1);
      return;
    }
    if (!connection) return;
    const appTarget: WebuiSessionTarget = target.target ?? { kind: "standalone" };
    void appsActions.openApp(connection, dispatch, { appId: target.appId, target: appTarget });
  }, [target, connection, dispatch]);

  const resolvePanelChat = useCallback(async (): Promise<string> => {
    if (panelChatId) return panelChatId;
    if (panelChatInFlightRef.current) return panelChatInFlightRef.current;
    if (!target) throw new Error("No app selected");
    if (!connection) throw new Error("Agent gateway is not ready");
    // A page opened from a chat keeps that chat. Only the sidebar entry has no
    // chat of its own, so only it falls back to the remembered one.
    const resume = target.origin === "entry"
      ? resumablePanelChat({ appId: target.appId, storage, tasks: state.agent.tasks })
      : null;
    const task = (async (): Promise<string> => {
      const epoch = panelChatEpochRef.current;
      const result = await openPanelChat({
        target,
        connection,
        ensureChatSubscription: (chatId) => bridge?.ensureChatSubscription(chatId),
        onNewChat: (chatId) => dispatch(agentActions.newChatCreated(chatId)),
        resumeChatId: resume?.chatId ?? null
      });
      if (panelChatEpochRef.current !== epoch) {
        // The user left this view while the chat was being created; attaching it
        // to the panel that replaced it would show the wrong conversation.
        return result.chatId;
      }
      panelChatNeedsTargetRef.current = result.isNewChat;
      panelChatModelPresetRef.current = result.modelPreset ?? null;
      if (!result.isNewChat && agentClient) {
        // The panel reads a chat it is not currently focused on from
        // `messagesByChatId`, so a resumed chat has to be hydrated explicitly.
        hydrateAgentThreadInBackground(
          agentClient,
          dispatch,
          result.chatId,
          resume?.sessionKey ?? undefined
        );
      }
      if (target.origin === "entry") {
        writeStoredAppChatId(storage, target.appId, result.chatId);
      }
      setPanelChatId(result.chatId);
      return result.chatId;
    })();
    panelChatInFlightRef.current = task;
    try {
      return await task;
    } finally {
      if (panelChatInFlightRef.current === task) panelChatInFlightRef.current = null;
    }
  }, [
    panelChatId,
    target,
    connection,
    bridge,
    dispatch,
    storage,
    state.agent.tasks,
    agentClient
  ]);

  const openChat = useCallback(async (input: {
    message?: string;
    context?: Record<string, unknown>;
  }): Promise<void> => {
    if (input.context) pendingAppContextRef.current = input.context;
    if (input.message) setPendingAppMessage(input.message);
    setPanelOpen(true);
  }, []);

  const consumePendingAppMessage = useCallback(() => setPendingAppMessage(null), []);

  const rememberModelContext = useCallback((context: Record<string, unknown>): void => {
    modelContextRef.current = context;
  }, []);

  /**
   * The provenance every panel message carries: which app, which view, and what
   * the user is looking at. Without the snapshot the model has to guess what
   * "the third note" means from the transcript alone.
   */
  const appContextForMessage = useCallback((): {
    appId: string;
    name: string;
    viewId: string;
    view?: Record<string, unknown>;
  } | undefined => {
    if (!target) return undefined;
    const view = pendingAppContextRef.current ?? modelContextRef.current;
    return {
      appId: target.appId,
      name: target.view.title || target.appId,
      viewId: target.view.viewId,
      ...(view ? { view } : {})
    };
  }, [target]);

  const sendAppMessage = useCallback(async (chatId: string, content: string): Promise<void> => {
    if (!connection || !target) throw new Error("App host is unavailable");
    const appContext = appContextForMessage();
    const sendTarget = panelChatNeedsTargetRef.current;
    const targetValue: WebuiSessionTarget | undefined = sendTarget
      ? target.target ?? { kind: "standalone" }
      : undefined;
    const modelPreset = sendTarget ? panelChatModelPresetRef.current : null;
    let clientRequestId: string;
    try {
      ({ clientRequestId } = await sendPanelUserMessage({
        connection,
        chatId,
        content,
        ...(targetValue ? { target: targetValue } : {}),
        sendTarget,
        modelPreset,
        source: "mcp-app",
        appId: target.appId,
        viewId: target.view.viewId,
        appControlled: true,
        appContext
      }));
    } catch (error) {
      if (
        sendTarget
        && error instanceof MemmyAgentMessageRejectedError
        && error.detail === "session_binding_rejected"
      ) {
        try {
          ({ clientRequestId } = await sendPanelUserMessage({
            connection,
            chatId,
            content,
            sendTarget: false,
            source: "mcp-app",
            appId: target.appId,
            viewId: target.view.viewId,
            appControlled: true,
            appContext
          }));
        } catch (retryError) {
          dispatch(agentActions.transientSendFailed(chatId));
          throw retryError;
        }
      } else {
        dispatch(agentActions.transientSendFailed(chatId));
        throw error;
      }
    }
    panelChatNeedsTargetRef.current = false;
    panelChatModelPresetRef.current = null;
    // Borrowing a chat to look at a card does not make it the app's chat;
    // actually talking in the panel does.
    pendingAppContextRef.current = null;
    writeStoredAppChatId(storage, target.appId, chatId);
    dispatch(agentActions.userMessageQueued({
      chatId,
      content,
      focus: true,
      clientRequestId,
      appId: target.appId,
      appControlled: true,
      ...(targetValue ? { target: targetValue } : {})
    }));
  }, [connection, target, dispatch, storage, appContextForMessage]);

  const sendUserMessage = useCallback(async (
    chatId: string,
    content: string,
    options?: AppChatPanelSendOptions
  ): Promise<void> => {
    if (!connection) throw new Error("Agent gateway is not ready");
    const appContext = appContextForMessage();
    let sendTarget = panelChatNeedsTargetRef.current;
    const targetValue: WebuiSessionTarget | undefined = sendTarget
      ? target?.target ?? { kind: "standalone" }
      : undefined;
    // An explicit pick from the panel's model selector outranks the preset the
    // chat was created with, which only matters for a brand-new session.
    const modelPreset = options?.modelPreset ?? (sendTarget ? panelChatModelPresetRef.current : null);
    const media = options?.media ?? [];
    let clientRequestId: string;
    try {
      ({ clientRequestId } = await sendPanelUserMessage({
        connection,
        chatId,
        content,
        ...(targetValue ? { target: targetValue } : {}),
        sendTarget,
        modelPreset,
        ...(media.length ? { media } : {}),
        ...(options?.clientRequestId ? { clientRequestId: options.clientRequestId } : {}),
        ...(appContext ? { appContext } : {})
      }));
    } catch (error) {
      // The panel chat may already have a session (for example after an app
      // message). Retry once without the one-shot target, which the gateway
      // rejects on an existing session.
      if (
        sendTarget
        && error instanceof MemmyAgentMessageRejectedError
        && error.detail === "session_binding_rejected"
      ) {
        try {
          ({ clientRequestId } = await sendPanelUserMessage({
            connection,
            chatId,
            content,
            sendTarget: false,
            modelPreset,
            ...(media.length ? { media } : {}),
            ...(options?.clientRequestId ? { clientRequestId: options.clientRequestId } : {}),
            ...(appContext ? { appContext } : {})
          }));
          sendTarget = false;
          panelChatNeedsTargetRef.current = false;
          panelChatModelPresetRef.current = null;
        } catch (retryError) {
          dispatch(agentActions.transientSendFailed(chatId));
          throw retryError;
        }
      } else {
        dispatch(agentActions.transientSendFailed(chatId));
        throw error;
      }
    }
    if (sendTarget) {
      panelChatNeedsTargetRef.current = false;
      panelChatModelPresetRef.current = null;
    }
    pendingAppContextRef.current = null;
    if (target) writeStoredAppChatId(storage, target.appId, chatId);
    dispatch(agentActions.userMessageQueued({
      chatId,
      content,
      focus: true,
      clientRequestId,
      ...(media.length
        ? { media: media.map((item) => ({ url: item.url, name: item.name, kind: item.kind, path: item.path })) }
        : {}),
      ...(targetValue ? { target: targetValue } : {})
    }));
  }, [connection, target, dispatch, storage, appContextForMessage]);

  const panelChatIdForView = target?.origin === "chat" ? target.chatId ?? null : panelChatId;
  // While the panel is open, its conversation owns the page: a tool result from
  // that chat updates this view instead of adding a second copy of the data.
  const liveChatIds = useMemo(
    () => (panelOpen && panelChatIdForView ? [panelChatIdForView] : []),
    [panelOpen, panelChatIdForView]
  );

  if (!target && pageError) {
    return (
      <AppFrame title={t("nav.apps")}>
        <div className="cuby-app-page flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="max-w-md text-sm text-status-error">{pageError.error}</div>
          <button
            type="button"
            onClick={() => {
              if (!connection) return;
              void appsActions.openApp(connection, dispatch, {
                appId: pageError.appId,
                ...(pageError.target ? { target: pageError.target } : {}),
                ...(pageError.chatId ? { chatId: pageError.chatId } : {}),
                ...(pageError.openPanel ? { openPanel: true } : {})
              });
            }}
            className="rounded-btn bg-action-sky px-3 py-1.5 text-xs text-white"
          >
            {t("app.page.retry")}
          </button>
        </div>
      </AppFrame>
    );
  }

  return (
    <AppFrame title={t("nav.apps")}>
      <AppPageView
        target={target}
        onReload={reload}
        aside={target && client && panelOpen ? (
          <div className="flex h-full min-h-0 shrink-0" style={panelResize.sidebarStyle}>
            <SidebarResizeHandle
              label={t("app.chat.resize")}
              width={panelResize.width}
              minWidth={panelResize.minWidth}
              maxWidth={panelResize.maxWidth}
              isResizing={panelResize.isResizing}
              onResizeStart={panelResize.beginResize}
              onResizeBy={panelResize.resizeBy}
            />
            <AppChatPanel
              open={panelOpen}
              appName={target.view.title || target.appId}
              chatId={panelChatIdForView}
              chatCopy={target ? state.apps.items.find((app) => app.id === target.appId)?.chat : undefined}
              pendingAppMessage={pendingAppMessage}
              onClose={() => {
                setPanelOpen(false);
                // A one-shot snapshot that was never sent should not attach to
                // whatever the user types next.
                pendingAppContextRef.current = null;
              }}
              onEnsureChat={resolvePanelChat}
              onAppMessage={sendAppMessage}
              onSendUserMessage={sendUserMessage}
              {...(agentClient
                ? { onUploadMedia: (attachments) => agentClient.uploadAgentMedia(attachments) }
                : {})}
              onPendingAppMessageConsumed={consumePendingAppMessage}
            />
          </div>
        ) : null}
      >
        {target && client ? (
          <AppViewHost
            key={`${target.view.viewId}:${reloadKey}`}
            view={target.view}
            chatId={target.bridgeChatId}
            client={client}
            layout="page"
            liveChatIds={liveChatIds}
            onOpenChat={openChat}
            onModelContext={rememberModelContext}
          />
        ) : target ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-text-ink/55">
            {t("app.view.hostUnavailable")}
          </div>
        ) : null}
      </AppPageView>
    </AppFrame>
  );
}
