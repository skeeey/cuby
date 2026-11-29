import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from "react";
import { Plus, Send, X } from "lucide-react";
import type { UploadAgentMediaInput, UploadedAgentMedia } from "../api/memmy-agent-client.js";
import { AgentModelSelector } from "../components/agent-model-selector.js";
import { useTranslation } from "../i18n/use-translation.js";
import { agentActions } from "../state/app-actions.js";
import type { AppPageTarget } from "../state/apps-slice.js";
import type { PendingAttachment } from "../state/agent-composer-state.js";
import { useAppState } from "../state/app-state.js";
import { AgentThreadMessages } from "./agent-thread-messages.js";
import {
  AGENT_ATTACHMENT_ACCEPT,
  ComposerMediaPreviewStrip,
  attachmentFilesFromDataTransfer,
  clipboardAttachmentFilesFromDataTransfer,
  dataTransferHasAttachmentFiles,
  encodePendingAgentImage,
  fileToPendingAttachment,
  isPendingAttachmentReadyForUpload,
  pendingAttachmentUploadInput,
  revokePendingAttachment,
  validateAgentMediaFiles
} from "./home-page.js";

export interface AppChatPanelSendOptions {
  media?: UploadedAgentMedia[];
  modelPreset?: string | null;
  clientRequestId?: string;
}

export interface AppChatPanelProps {
  open: boolean;
  appName: string;
  chatId: string | null;
  /** Empty-state copy declared by the app (`chat` in its manifest). */
  chatCopy?: { intro?: string; starters?: string[] };
  pendingAppMessage?: string | null;
  onClose: () => void;
  onEnsureChat: () => Promise<string>;
  onAppMessage: (chatId: string, content: string) => Promise<void>;
  onSendUserMessage?: (chatId: string, content: string, options?: AppChatPanelSendOptions) => Promise<void>;
  /** Uploads staged attachments. Without it the composer hides the attach action. */
  onUploadMedia?: (attachments: UploadAgentMediaInput[]) => Promise<UploadedAgentMedia[]>;
  onPendingAppMessageConsumed?: () => void;
}

export async function ensurePanelChat(input: {
  target: Pick<AppPageTarget, "origin" | "chatId">;
  newChat: () => Promise<string>;
}): Promise<string> {
  if (input.target.origin === "chat" && input.target.chatId) {
    return input.target.chatId;
  }
  return input.newChat();
}

export function panelErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const detail = (error as { detail?: unknown }).detail;
    const reason = (error as { reason?: unknown }).reason;
    if (typeof detail === "string" && detail) {
      return typeof reason === "string" && reason ? `${detail}: ${reason}` : detail;
    }
    return error.message;
  }
  return String(error);
}

export function panelMessageMeta(message: { role: string; appId?: string; appControlled?: boolean }): string {
  return `${message.role}${message.appId ? ` · ${message.appId}` : ""}`;
}

const PANEL_DRAFT_SCOPE_KEY = "app-chat-draft";

export function AppChatPanel(props: AppChatPanelProps) {
  const { state, dispatch } = useAppState();
  const { t } = useTranslation();
  const [resolvedChatId, setResolvedChatId] = useState<string | null>(props.chatId);
  const [error, setError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const sentPendingRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  const currentChatId = props.chatId ?? resolvedChatId;
  const starters = props.chatCopy?.starters ?? [];
  const emptyCopy = props.chatCopy?.intro ?? t("app.chat.empty");

  // The panel's model choice lives in Agent state under the chat it belongs to, so
  // it survives a panel close/reopen and matches what the home composer shows.
  const modelScopeKey = currentChatId ?? PANEL_DRAFT_SCOPE_KEY;
  const modelWorkspaceMode = state.bootstrap?.app.userMode === "byok" ? "byok" : "account";
  const pendingModelPreset = state.agent.pendingPresetByScope[modelScopeKey] ?? null;

  attachmentsRef.current = pendingAttachments;

  /** Starters are templates: they fill the composer so the user can edit before sending. */
  const applyStarter = (starter: string): void => {
    setDraft(starter);
    inputRef.current?.focus();
  };

  const clearAttachments = useCallback((): void => {
    setPendingAttachments((current) => {
      for (const item of current) revokePendingAttachment(item);
      return [];
    });
  }, []);

  useEffect(() => {
    if (!props.open) return;
    if (props.chatId) {
      setResolvedChatId(props.chatId);
      return;
    }
    let cancelled = false;
    setError(null);
    void props.onEnsureChat()
      .then((chatId) => {
        if (!cancelled) setResolvedChatId(chatId);
      })
      .catch((ensureError) => {
        if (!cancelled) setError(panelErrorMessage(ensureError));
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, props.chatId, props.onEnsureChat]);

  // A different chat means a different conversation: staged files must not leak
  // into it. The very first chat id is not a switch, so drafts survive creation.
  const attachmentChatIdRef = useRef<string | null>(currentChatId);
  useEffect(() => {
    if (attachmentChatIdRef.current === currentChatId) return;
    if (attachmentChatIdRef.current !== null) clearAttachments();
    attachmentChatIdRef.current = currentChatId;
  }, [currentChatId, clearAttachments]);

  useEffect(() => {
    if (!props.pendingAppMessage) {
      sentPendingRef.current = null;
    }
  }, [props.pendingAppMessage]);

  useEffect(() => {
    if (!props.open || !props.pendingAppMessage || !currentChatId) return;
    if (sentPendingRef.current === props.pendingAppMessage) return;
    sentPendingRef.current = props.pendingAppMessage;
    let cancelled = false;
    setSending(true);
    void props.onAppMessage(currentChatId, props.pendingAppMessage)
      .then(() => {
        if (!cancelled) props.onPendingAppMessageConsumed?.();
      })
      .catch((sendError) => {
        if (!cancelled) setError(panelErrorMessage(sendError));
      })
      .finally(() => {
        if (!cancelled) setSending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    props.open,
    props.pendingAppMessage,
    currentChatId,
    props.onAppMessage,
    props.onPendingAppMessageConsumed
  ]);

  const messages = currentChatId
    ? currentChatId === state.agent.currentChatId
      ? state.agent.messages
      : state.agent.messagesByChatId[currentChatId] ?? []
    : [];

  const encodeStagedImage = async (id: string, file: File): Promise<void> => {
    try {
      const encoded = await encodePendingAgentImage(file);
      setPendingAttachments((current) => current.map((item) => item.id === id && item.kind === "image"
        ? {
            ...item,
            status: "ready",
            encodedBlob: encoded.blob,
            encodedMime: encoded.mime,
            encodedBytes: encoded.bytes,
            normalized: encoded.normalized,
            errorKey: undefined
          }
        : item));
    } catch {
      setPendingAttachments((current) => {
        const failed = current.find((item) => item.id === id);
        if (failed) revokePendingAttachment(failed);
        return current.filter((item) => item.id !== id);
      });
      setMediaError(t("home.media.error.sendReadFailed"));
    }
  };

  const attachFiles = async (files: File[]): Promise<void> => {
    // Without an uploader there is nothing to send files with, so paste and drop
    // must stay inert instead of staging attachments that can never be sent.
    if (!files.length || !props.onUploadMedia) return;
    try {
      const validation = await validateAgentMediaFiles(files, t, attachmentsRef.current);
      if (!validation.files.length) {
        if (validation.duplicateCount) setMediaError(t("home.media.error.duplicateAttachment"));
        return;
      }
      const staged = validation.files.map((item) => fileToPendingAttachment(item.file, item.sourceKey, item.classification));
      setPendingAttachments((current) => [...current, ...staged]);
      setMediaError(null);
      for (const [index, pending] of staged.entries()) {
        if (pending.kind === "image") void encodeStagedImage(pending.id, validation.files[index]!.file);
      }
    } catch (attachError) {
      setMediaError(attachError instanceof Error ? attachError.message : String(attachError));
    }
  };

  const selectFiles = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(event.target.files ?? []);
    try {
      await attachFiles(files);
    } finally {
      event.target.value = "";
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!props.onUploadMedia) return;
    const files = clipboardAttachmentFilesFromDataTransfer(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    void attachFiles(files);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>): void => {
    if (!props.onUploadMedia || !dataTransferHasAttachmentFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    if (!props.onUploadMedia || !dataTransferHasAttachmentFiles(event.dataTransfer)) return;
    event.preventDefault();
    const files = attachmentFilesFromDataTransfer(event.dataTransfer);
    if (!files.length) return;
    void attachFiles(files).then(() => inputRef.current?.focus());
  };

  const removeAttachment = (id: string): void => {
    setPendingAttachments((current) => {
      const removed = current.find((item) => item.id === id);
      if (removed) revokePendingAttachment(removed);
      return current.filter((item) => item.id !== id);
    });
    setMediaError(null);
  };

  const hasPayload = Boolean(draft.trim() || pendingAttachments.length);
  const blockedByEncoding = pendingAttachments.some((item) => !isPendingAttachmentReadyForUpload(item));
  const canSubmit = hasPayload && !blockedByEncoding && Boolean(props.onSendUserMessage) && Boolean(currentChatId) && !sending;

  const submit = async (): Promise<void> => {
    const content = draft.trim();
    if (!currentChatId || !props.onSendUserMessage) return;
    if (!content && !pendingAttachments.length) return;
    if (blockedByEncoding) {
      setMediaError(t("home.media.error.sendReadFailed"));
      return;
    }
    const staged = pendingAttachments;
    setMediaError(null);
    setError(null);
    setSending(true);
    try {
      const media = staged.length
        ? await props.onUploadMedia?.(staged.map(pendingAttachmentUploadInput))
        : [];
      const clientRequestId = crypto.randomUUID();
      // An explicit pick has to be committed to this chat, otherwise the
      // selector would snap back to the previous model after the turn starts.
      const explicitPreset = pendingModelPreset ?? null;
      if (explicitPreset) {
        dispatch(agentActions.modelSelectionRequestStarted(modelScopeKey, currentChatId, clientRequestId, explicitPreset));
      }
      await props.onSendUserMessage(currentChatId, content, {
        ...(media?.length ? { media } : {}),
        ...(explicitPreset ? { modelPreset: explicitPreset } : {}),
        clientRequestId
      });
      setDraft("");
      for (const item of staged) revokePendingAttachment(item);
      setPendingAttachments([]);
    } catch (sendError) {
      setError(panelErrorMessage(sendError));
    } finally {
      setSending(false);
    }
  };

  if (!props.open) return null;

  return (
    <aside
      className="cuby-app-chat-panel flex h-full w-full min-w-0 flex-col bg-background-paper"
      aria-label={`${props.appName} ${t("app.chat.panelTitle")}`}
    >
      <header className="cuby-app-chat-panel__header flex items-center gap-2 border-b border-border-stone px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-ink">
          {props.appName} · {t("app.chat.panelTitle")}
        </span>
        <button
          type="button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={props.onClose}
          className="inline-flex h-7 w-7 items-center justify-center rounded-btn text-text-ink/55 hover:bg-canvas-oat"
        >
          <X size={14} />
        </button>
      </header>
      {error ? <div className="px-3 py-2 text-xs text-status-error">{error}</div> : null}
      <div className="cuby-app-chat-panel__scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="agent-conversation-content space-y-3">
          {messages.length ? (
            <AgentThreadMessages
              chatScopeKey={currentChatId ?? "app-chat"}
              chatId={currentChatId}
              messages={messages}
              isSending={state.agent.isSending}
            />
          ) : (
            <div className="py-6 text-left">
              <p className="m-0 text-left text-xs leading-relaxed text-text-ink/60">{emptyCopy}</p>
              {starters.length ? (
                <div className="mt-3 flex flex-col gap-1.5">
                  {starters.map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      onClick={() => applyStarter(starter)}
                      className="cuby-app-chat-panel__starter w-full rounded-btn border border-border-stone bg-background-paper px-3 py-2 text-left text-xs text-text-ink hover:bg-canvas-oat"
                    >
                      {starter}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
      <div className="border-t border-border-stone p-2">
        {mediaError ? <div className="px-1 pb-1 text-xs text-status-error">{mediaError}</div> : null}
        <div
          className="agent-composer-shell agent-composer-shell--expanded rounded-card-lg"
          onDragOver={handleDragOver}
          onDrop={handleDrop}
        >
          <ComposerMediaPreviewStrip
            items={pendingAttachments}
            onRemove={removeAttachment}
            removeLabel={t("common.remove")}
            selectedLabel={t("app.chat.attach")}
            t={t}
          />
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onPaste={handlePaste}
            rows={1}
            placeholder={t("app.chat.placeholder")}
            className="agent-composer-input--conversation block w-full resize-none rounded-card-lg bg-background-paper py-3 pl-4 pr-3 text-sm focus:outline-none placeholder:text-text-ink/40"
          />
          <div className="agent-composer-toolbar">
            <div className="agent-composer-toolbar__leading" />
            <div className="composer-actions">
              <AgentModelSelector
                mode={modelWorkspaceMode}
                scopeKey={modelScopeKey}
                disabled={sending || state.agent.isSending}
                seedConfig={state.modelConfig}
              />
              {props.onUploadMedia ? (
                <button
                  type="button"
                  aria-label={t("app.chat.attach")}
                  title={t("app.chat.attach")}
                  onClick={() => fileInputRef.current?.click()}
                  className="composer-action-btn"
                >
                  <Plus size={15} strokeWidth={2} />
                </button>
              ) : null}
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void submit()}
                aria-label={t("app.chat.send")}
                title={t("app.chat.send")}
                className={`composer-action-submit ${
                  canSubmit
                    ? "bg-action-sky text-white hover:bg-action-sky-hover shadow-sm cursor-pointer"
                    : "bg-text-ink/25 text-white cursor-not-allowed"
                }`}
              >
                <Send size={14} className="translate-y-[1px]" />
              </button>
            </div>
          </div>
        </div>
        {props.onUploadMedia ? (
          <input
            ref={fileInputRef}
            type="file"
            accept={AGENT_ATTACHMENT_ACCEPT}
            multiple
            hidden
            className="hidden"
            onChange={(event) => void selectFiles(event)}
          />
        ) : null}
      </div>
    </aside>
  );
}
