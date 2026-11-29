import type { AgentAppView, AppBridgeTransport } from "./app-view-types.js";

const PROTOCOL_VERSION = "2026-01-26";
const INIT_TIMEOUT_MS = 5000;
/**
 * Must stay in step with `App/memmy-agent/src/apps/context.ts`: same budget,
 * same reductions, so what the panel sends is what the runtime would produce.
 */
const MAX_MODEL_CONTEXT_CHARS = 2000;
const COMPACTION_LEVELS = [
  { arrayItems: 10, stringChars: 120 },
  { arrayItems: 5, stringChars: 80 },
  { arrayItems: 3, stringChars: 50 },
] as const;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function limitNode(
  value: unknown,
  limits: { arrayItems: number; stringChars: number },
  insideArray: boolean,
): unknown {
  if (typeof value === "string") {
    if (!insideArray) return value;
    return value.length > limits.stringChars ? `${value.slice(0, limits.stringChars)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, limits.arrayItems).map((item) => limitNode(item, limits, true));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (UNSAFE_KEYS.has(key)) continue;
      out[key] = limitNode(child, limits, insideArray);
    }
    return out;
  }
  return value;
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  let plain: unknown;
  try {
    plain = JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
  if (!plain || typeof plain !== "object" || Array.isArray(plain)) return null;
  if (!Object.keys(plain as Record<string, unknown>).length) return null;
  if (JSON.stringify(plain).length <= MAX_MODEL_CONTEXT_CHARS) {
    return plain as Record<string, unknown>;
  }
  // A snapshot that is a little too big is still worth sending: shrink its
  // lists rather than throwing the whole view away. An oversized single string
  // is the exception — clipping it would produce a sentence fragment — so it
  // falls through to null below.
  for (const limits of COMPACTION_LEVELS) {
    const compacted = limitNode(plain, limits, false) as Record<string, unknown>;
    if (JSON.stringify(compacted).length <= MAX_MODEL_CONTEXT_CHARS) return compacted;
  }
  return null;
}

/**
 * Reads the view snapshot an app attached to `ui/update-model-context`.
 *
 * The spec leaves the payload app-defined, so both `{ context }` and a bare
 * object are accepted.
 */
export function readModelContext(params: unknown): Record<string, unknown> | null {
  const wrapper = params && typeof params === "object" && !Array.isArray(params)
    ? (params as Record<string, unknown>).context
    : undefined;
  return plainRecord(wrapper) ?? plainRecord(params);
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (
      block && typeof block === "object" && (block as any).type === "text"
        && typeof (block as any).text === "string"
        ? (block as any).text
        : ""
    ))
    .filter(Boolean)
    .join("\n")
    .trim();
}

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: any;
  result?: any;
  error?: any;
};

export class AppViewBridge {
  readonly iframeWindow: { postMessage(message: unknown, targetOrigin: string): void } | null;
  private readonly view: AgentAppView;
  private readonly hostContext: () => Record<string, unknown>;
  private readonly transport: AppBridgeTransport;
  private readonly openLink?: (url: string) => Promise<void>;
  private readonly downloadFile?: (contents: unknown[]) => Promise<any>;
  private readonly onDisplayModeChange?: (mode: "inline" | "fullscreen") => void;
  private readonly onSizeChange?: (size: { width?: number; height?: number }) => void;
  private readonly onError?: (message: string) => void;
  private readonly onInitialized?: () => void;
  private readonly onModelContext?: (context: Record<string, unknown>) => void;
  private readonly layout: "inline" | "page";
  private readonly onOpenChat?: (input: {
    message?: string;
    context?: Record<string, unknown>;
  }) => Promise<void>;
  private listening = false;
  private initialized = false;
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onWindowMessage = (event: MessageEvent): void => {
    void this.handleMessage(event);
  };

  constructor(input: {
    iframe: { contentWindow: { postMessage(message: unknown, targetOrigin: string): void } | null };
    view: AgentAppView;
    hostContext: () => Record<string, unknown>;
    transport: AppBridgeTransport;
    openLink?: (url: string) => Promise<void>;
    downloadFile?: (contents: unknown[]) => Promise<any>;
    onDisplayModeChange?: (mode: "inline" | "fullscreen") => void;
    onSizeChange?: (size: { width?: number; height?: number }) => void;
    onError?: (message: string) => void;
    /** Fires once the app finished `ui/initialize`; notifications sent earlier are dropped by it. */
    onInitialized?: () => void;
    /** Latest view snapshot reported by the app; attached to the next panel message. */
    onModelContext?: (context: Record<string, unknown>) => void;
    layout?: "inline" | "page";
    onOpenChat?: (input: {
      message?: string;
      context?: Record<string, unknown>;
    }) => Promise<void>;
  }) {
    this.iframeWindow = input.iframe.contentWindow;
    this.view = input.view;
    this.hostContext = input.hostContext;
    this.transport = input.transport;
    this.openLink = input.openLink;
    this.downloadFile = input.downloadFile;
    this.onDisplayModeChange = input.onDisplayModeChange;
    this.onSizeChange = input.onSizeChange;
    this.onError = input.onError;
    this.onInitialized = input.onInitialized;
    this.onModelContext = input.onModelContext;
    this.layout = input.layout ?? "inline";
    this.onOpenChat = input.onOpenChat;
  }

  start(): void {
    if (this.listening) return;
    this.listening = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("message", this.onWindowMessage);
    }
    this.initTimer = setTimeout(() => {
      if (!this.initialized) this.onError?.("MCP app did not initialize within 5s");
    }, INIT_TIMEOUT_MS);
    this.initTimer.unref?.();
  }

  async handleMessage(event: { source?: unknown; data?: unknown }): Promise<void> {
    if (event.source !== this.iframeWindow) return;
    const message = event.data as JsonRpcMessage;
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") return;
    if (message.id !== undefined && typeof message.method === "string") {
      await this.handleRequest(message);
      return;
    }
    if (typeof message.method === "string") {
      this.handleNotification(message);
    }
  }

  sendToolInput(args: Record<string, unknown>): void {
    this.post({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-input",
      params: { arguments: args },
    });
  }

  sendToolResult(result: unknown): void {
    this.post({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: result,
    });
  }

  sendHostContextChanged(context: Record<string, unknown>): void {
    this.post({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: context,
    });
  }

  async teardown(): Promise<void> {
    this.post({
      jsonrpc: "2.0",
      method: "ui/resource-teardown",
      params: {},
    });
    this.stopListening();
  }

  private async handleRequest(message: JsonRpcMessage): Promise<void> {
    const method = message.method;
    try {
      switch (method) {
        case "ui/initialize":
          this.respond(message.id, {
            protocolVersion: PROTOCOL_VERSION,
            hostInfo: { name: "Cuby", version: "0.0.0" },
            hostCapabilities: {
              ...(this.openLink ? { openLinks: {} } : {}),
              ...(this.downloadFile ? { downloadFile: {} } : {}),
              // Advertise the panel only when the app could actually use it: the panel
              // exists for page-layout views, and `ui/open-chat` / `ui/message` still
              // require `appMessages: "allow"`. Otherwise a probe would report a
              // capability that throws on use.
              ...(this.onOpenChat && this.view.capabilities?.appMessages === "allow"
                ? { chatPanel: {} }
                : {}),
              serverTools: {},
              serverResources: {},
            },
            hostContext: this.hostContext(),
          });
          return;
        case "tools/call": {
          const params = message.params ?? {};
          const result = await this.transport.callTool({
            appId: this.view.appId,
            viewId: this.view.viewId,
            tool: String(params.name ?? ""),
            arguments: params.arguments ?? {},
            timeoutMs: (this.view.toolTimeout ?? 30) * 1000,
          });
          this.respond(message.id, result);
          return;
        }
        case "resources/read": {
          const params = message.params ?? {};
          const result = await this.transport.readResource({
            appId: this.view.appId,
            viewId: this.view.viewId,
            uri: String(params.uri ?? ""),
            timeoutMs: (this.view.toolTimeout ?? 30) * 1000,
          });
          this.respond(message.id, result);
          return;
        }
        case "ui/message": {
          const params = message.params ?? {};
          if (this.layout === "page") {
            if (this.view.capabilities?.appMessages !== "allow") {
              throw new Error("chat panel is not allowed");
            }
            if (!this.onOpenChat) throw new Error("chat panel is unavailable");
            const text = textFromContent(params.content);
            if (!text) throw new Error("ui/message requires text content");
            await this.onOpenChat({ message: text });
            this.respond(message.id, {});
            return;
          }
          const result = await this.transport.sendMessage({
            appId: this.view.appId,
            viewId: this.view.viewId,
            content: Array.isArray(params.content) ? params.content : [],
          });
          this.respond(message.id, result ?? {});
          return;
        }
        case "ui/open-chat": {
          if (this.view.capabilities?.appMessages !== "allow") {
            throw new Error("chat panel is not allowed");
          }
          if (!this.onOpenChat) throw new Error("chat panel is unavailable");
          const messageText = typeof message.params?.message === "string"
            ? message.params.message.trim()
            : "";
          // A structured snapshot beats prose: the app knows which note is
          // selected, the user should not have to describe it.
          const context = readModelContext(message.params?.context);
          await this.onOpenChat({
            ...(messageText ? { message: messageText } : {}),
            ...(context ? { context } : {})
          });
          this.respond(message.id, {});
          return;
        }
        case "ui/open-link": {
          const url = String(message.params?.url ?? "");
          if (!/^https?:\/\//i.test(url) || !this.openLink) {
            throw new Error("open-link is not allowed");
          }
          await this.openLink(url);
          this.respond(message.id, {});
          return;
        }
        case "ui/download-file": {
          if (!this.downloadFile) throw new Error("download-file is not allowed");
          await this.downloadFile(
            Array.isArray(message.params?.contents) ? message.params.contents : [],
          );
          this.respond(message.id, {});
          return;
        }
        case "ui/request-display-mode": {
          if (this.layout === "page") {
            this.respond(message.id, { mode: "fullscreen" });
            return;
          }
          const mode = message.params?.mode;
          if (mode !== "inline" && mode !== "fullscreen") {
            throw new Error("unsupported display mode");
          }
          this.onDisplayModeChange?.(mode);
          this.respond(message.id, { mode });
          return;
        }
        case "ui/update-model-context": {
          const context = readModelContext(message.params);
          if (context) this.onModelContext?.(context);
          this.respond(message.id, {});
          return;
        }
        default:
          this.respondError(message.id, -32601, `Unknown method: ${String(method)}`);
      }
    } catch (error) {
      this.respondError(
        message.id,
        -32603,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private handleNotification(message: JsonRpcMessage): void {
    switch (message.method) {
      case "ui/notifications/initialized":
        this.initialized = true;
        if (this.initTimer) {
          clearTimeout(this.initTimer);
          this.initTimer = null;
        }
        this.sendToolInput((this.view.arguments ?? {}) as Record<string, unknown>);
        this.sendToolResult(this.view.initialResult ?? { content: [] });
        this.onInitialized?.();
        return;
      case "ui/notifications/size-changed":
        this.onSizeChange?.({
          ...(typeof message.params?.width === "number" ? { width: message.params.width } : {}),
          ...(typeof message.params?.height === "number" ? { height: message.params.height } : {}),
        });
        return;
      case "ui/notifications/request-teardown":
        void this.teardown();
        return;
      default:
        return;
    }
  }

  private respond(id: unknown, result: unknown): void {
    this.post({ jsonrpc: "2.0", id, result });
  }

  private respondError(id: unknown, code: number, message: string): void {
    this.post({ jsonrpc: "2.0", id, error: { code, message } });
  }

  private post(message: unknown): void {
    this.iframeWindow?.postMessage(message, "*");
  }

  private stopListening(): void {
    if (!this.listening) return;
    this.listening = false;
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("message", this.onWindowMessage);
    }
  }
}
