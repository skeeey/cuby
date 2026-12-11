import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AppHostSummary } from "@memmy/local-api-contracts";
import { isAppOrganizationScoped, isAppVisibleToOrganization } from "@memmy/local-api-contracts";
import semver from "semver";
import { VERSION } from "../version.js";
import {
  connectMcpServer,
  MCPToolWrapper,
  sanitizeName,
  type McpServerConnection,
} from "../core/agent-runtime/tools/mcp.js";
import {
  ANONYMOUS_IDENTITY,
  organizationDataSegment,
  sameAppIdentity,
  type AppIdentity,
} from "./identity.js";
import { loadAppRegistry, type AppRegistryEntry } from "./registry.js";
import type { AppRoots } from "./roots.js";
import {
  assertRuntimeUsable,
  describeAppStartFailure,
  resolveServerCommand,
} from "./runtime-probe.js";
import { appLogPath, readAppLogTail } from "./app-logs.js";
import { AppViewStore, readUiResourceUri, type AppViewEvent } from "./view.js";

export type AppState =
  | "discovered"
  | "validated"
  | "enabled"
  | "starting"
  | "ready"
  | "failed"
  | "disabled"
  | "missing_credentials";

export type AppStatus = {
  id: string;
  version: string;
  source: AppRegistryEntry["source"];
  state: AppState;
  error: string | null;
  toolNames: string[];
  viewUris: string[];
};

export type AppSessionContext = {
  sessionKey?: string | null;
  workspace?: string | null;
};

export type AppManagerOptions = {
  entries: AppRegistryEntry[];
  roots: AppRoots;
  /**
   * Who is signed in at construction time. Defaults to anonymous, which hides
   * every organization-scoped app rather than exposing it.
   */
  identity?: AppIdentity;
  registerTool: (tool: any) => void;
  unregisterTool: (name: string) => void;
  connect?: (name: string, cfg: any) => Promise<McpServerConnection>;
  logger?: Pick<Console, "info" | "warn" | "error">;
  now?: () => number;
};

type AppRuntime = {
  entry: AppRegistryEntry;
  status: AppStatus;
  store: AppViewStore;
  global: McpServerConnection | null;
  sessions: Map<string, McpServerConnection>;
  sessionStarts: Map<string, Promise<McpServerConnection>>;
  sessionWorkspaces: Map<string, string | null>;
  idleTimers: Map<string, NodeJS.Timeout>;
  sessionFailures: Map<string, { failures: number; nextRetryAt: number }>;
  failures: number;
  nextRetryAt: number;
};

const SESSION_IDLE_MS = 10 * 60 * 1000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function closeConnection(connection: McpServerConnection | null | undefined): Promise<void> {
  if (!connection) return;
  try {
    await connection.close();
  } catch {
    // A closing app server may already have exited.
  }
}

export class AppManager {
  private readonly entries: AppRegistryEntry[];
  private readonly roots: AppRoots;
  private readonly registerTool: (tool: any) => void;
  private readonly unregisterTool: (name: string) => void;
  private readonly connect: (name: string, cfg: any) => Promise<McpServerConnection>;
  private readonly logger: Pick<Console, "info" | "warn" | "error">;
  private readonly now: () => number;
  private readonly apps = new Map<string, AppRuntime>();
  /**
   * Runtime probes keyed by app build.
   *
   * Cleared with the runtimes: an app directory is a different directory after
   * an upgrade, so a probe result is only valid for the build that produced it.
   */
  private readonly probations = new Map<
    string,
    Promise<{ command: string; version: string | null }>
  >();
  /** Apps this identity may not see: known by id so `open` can say why. */
  private readonly hidden = new Set<string>();
  private identity: AppIdentity;
  private initialized = false;
  /** Serializes start/stop so two identity switches cannot both spawn servers. */
  private lifecycle: Promise<void> = Promise.resolve();

  constructor(options: AppManagerOptions) {
    this.entries = options.entries;
    this.roots = options.roots;
    this.identity = options.identity ?? ANONYMOUS_IDENTITY;
    this.registerTool = options.registerTool;
    this.unregisterTool = options.unregisterTool;
    this.connect = options.connect ?? connectMcpServer;
    this.logger = options.logger ?? console;
    this.now = options.now ?? Date.now;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.runLifecycle(() => this.startAll());
  }

  private runLifecycle(task: () => Promise<void>): Promise<void> {
    const next = this.lifecycle.then(task, task);
    this.lifecycle = next.catch(() => undefined);
    return next;
  }

  getIdentity(): AppIdentity {
    return { ...this.identity };
  }

  /**
   * Re-evaluates every app for a new identity.
   *
   * Teardown is total rather than incremental: both visibility and the data
   * directory depend on the identity, and an app server started under one
   * organization keeps the `APP_DATA` it was given. Leaving it running while
   * swapping directories underneath would serve the previous organization's
   * data. Restarting everything is the only state that cannot be half-right.
   */
  async applyIdentity(next: AppIdentity): Promise<void> {
    if (sameAppIdentity(this.identity, next)) return;
    this.identity = next;
    if (!this.initialized) return;
    await this.runLifecycle(async () => {
      await this.teardownAll();
      await this.startAll();
    });
  }

  /**
   * Re-reads the registry and restarts the host.
   *
   * Used after a package is installed on disk: the new app has to appear in the
   * sidebar with a live server, and an upgrade must not keep the previous
   * build's process (its `APP_ROOT` points at a directory that was swapped).
   */
  async reload(): Promise<void> {
    const { entries, errors } = loadAppRegistry(this.roots);
    for (const error of errors) this.logger.warn(`[apps] ${error.path}: ${error.message}`);
    if (!this.initialized) {
      this.entries.length = 0;
      this.entries.push(...entries);
      return;
    }
    await this.runLifecycle(async () => {
      await this.teardownAll();
      this.entries.length = 0;
      this.entries.push(...entries);
      await this.startAll();
    });
  }

  /** Whether this identity may see the app; `dev` sources bypass the check. */
  isVisible(entry: AppRegistryEntry): boolean {
    if (entry.source === "dev") return true;
    return isAppVisibleToOrganization(entry.manifest.access, this.identity.organizationName);
  }

  list(): AppStatus[] {
    return [...this.apps.values()].map((runtime) => ({ ...runtime.status, toolNames: [...runtime.status.toolNames], viewUris: [...runtime.status.viewUris] }));
  }

  getStatus(id: string): AppStatus | undefined {
    const status = this.apps.get(id)?.status;
    return status ? { ...status, toolNames: [...status.toolNames], viewUris: [...status.viewUris] } : undefined;
  }

  summaries(): AppHostSummary[] {
    return [...this.apps.values()].map((runtime) => {
      const { entry, status } = runtime;
      const manifest = entry.manifest;
      const ui = manifest.ui;
      const resources = (ui?.resources ?? []).map((resource) => ({ uri: resource.uri }));
      return {
        id: status.id,
        name: manifest.name,
        ...(manifest.description ? { description: manifest.description } : {}),
        ...(manifest.chat
          ? {
              chat: {
                ...(manifest.chat.intro ? { intro: manifest.chat.intro } : {}),
                ...(manifest.chat.starters ? { starters: [...manifest.chat.starters] } : {}),
              },
            }
          : {}),
        version: status.version,
        source: status.source,
        state: status.state,
        error: status.error,
        ui: {
          defaultResourceUri: ui?.defaultResourceUri ?? null,
          resources,
          displayModes: ui?.displayModes ?? ["inline", "fullscreen"],
          prefersBorder: ui?.prefersBorder ?? true,
          csp: ui?.csp ?? {},
        },
        capabilities: {
          openLinks: manifest.capabilities.openLinks === true,
          downloads: manifest.capabilities.downloads === true,
          appMessages: manifest.capabilities.appMessages,
        },
        entryPoints: (manifest.entryPoints ?? []).map((entryPoint) => ({
          surface: entryPoint.surface,
          title: entryPoint.title,
          ...(entryPoint.description ? { description: entryPoint.description } : {}),
          ...(entryPoint.icon ? { icon: entryPoint.icon } : {}),
        })),
        hasUi: resources.length > 0,
      };
    });
  }

  async openEntryPoint(
    appId: string,
    context: AppSessionContext,
    options?: { entryPointIndex?: number },
  ): Promise<AppViewEvent> {
    const runtime = this.requireVisibleRuntime(appId);
    const manifest = runtime.entry.manifest;
    if (runtime.status.state === "disabled") {
      throw new Error(`App ${appId} is disabled`);
    }
    if (runtime.status.state === "missing_credentials") {
      throw new Error(runtime.status.error ?? `App ${appId} is missing credentials`);
    }
    if (manifest.server.scope === "global" && runtime.status.state === "failed") {
      await this.retryApp(appId);
    }

    const connection = await this.sessionFor(appId, context);
    const entryPoints = (manifest.entryPoints ?? []).filter((entryPoint) => entryPoint.surface === "home");
    const entryPoint = entryPoints[options?.entryPointIndex ?? 0];
    const action = entryPoint?.action;
    const toolTimeout = manifest.server.toolTimeout ?? 30;
    const capabilities = {
      openLinks: manifest.capabilities.openLinks === true,
      downloads: manifest.capabilities.downloads === true,
      appMessages: manifest.capabilities.appMessages,
    };

    if (action?.kind === "tool") {
      const toolDef = connection.tools.find((tool: any) => tool.name === action.tool);
      if (!toolDef) {
        throw new Error(`App ${appId} entry tool not found: ${action.tool}`);
      }
      const args = action.arguments ?? {};
      const result = await connection.session.callTool(action.tool, args, toolTimeout);
      if (result?.isError === true) {
        throw new Error(`App ${appId} entry tool failed`);
      }
      const resourceUri = readUiResourceUri(toolDef._meta) ?? manifest.ui?.defaultResourceUri;
      if (!resourceUri) {
        throw new Error(`App ${appId} entry has no ui resource`);
      }
      return runtime.store.create({
        appId,
        resourceUri,
        toolName: action.tool,
        title: entryPoint?.title ?? manifest.name,
        arguments: args,
        result,
        prefersBorder: manifest.ui?.prefersBorder,
        csp: manifest.ui?.csp,
        capabilities,
        toolTimeout,
      });
    }

    const resourceUri = manifest.ui?.defaultResourceUri ?? manifest.ui?.resources[0]?.uri;
    if (!resourceUri) {
      throw new Error(`App ${appId} has no ui`);
    }
    return runtime.store.create({
      appId,
      resourceUri,
      toolName: "app_home",
      title: entryPoint?.title ?? manifest.name,
      arguments: {},
      result: { content: [] },
      prefersBorder: manifest.ui?.prefersBorder,
      csp: manifest.ui?.csp,
      capabilities,
      toolTimeout,
    });
  }

  async retryApp(appId: string): Promise<void> {
    const runtime = this.requireVisibleRuntime(appId);
    if (runtime.entry.manifest.server.scope !== "global") return;
    if (runtime.status.state !== "failed") return;
    if (runtime.failures >= 3 || this.now() < runtime.nextRetryAt) return;

    runtime.status.state = "starting";
    let command: string | undefined;
    try {
      const appDataDir = this.appDataDir(runtime.entry);
      await mkdir(appDataDir, { recursive: true });
      const config = await this.prepareServerConfig(runtime.entry, appDataDir, null);
      command = config.command;
      const connection = await this.connect(appId, config);
      runtime.global = connection;
      this.registerConnectionTools(runtime, connection);
      runtime.status.state = "ready";
      runtime.status.error = null;
      runtime.failures = 0;
      runtime.nextRetryAt = 0;
    } catch (error) {
      const message = await this.failureMessage(runtime.entry, error, command);
      runtime.failures += 1;
      runtime.nextRetryAt = this.now() + Math.min(60_000, 1000 * 2 ** runtime.failures);
      runtime.status.state = "failed";
      runtime.status.error = message;
      this.unregisterRuntimeTools(runtime);
      throw new Error(message);
    }
  }

  async sessionFor(appId: string, context: AppSessionContext): Promise<McpServerConnection> {
    const runtime = this.requireVisibleRuntime(appId);
    const scope = runtime.entry.manifest.server.scope;
    if (scope === "global") {
      if (
        runtime.status.state === "failed"
        && (runtime.failures >= 3 || this.now() < runtime.nextRetryAt)
      ) {
        throw new Error(runtime.status.error ?? `App ${appId} is not available`);
      }
      if (!runtime.global) throw new Error(`App ${appId} is not running`);
      return runtime.global;
    }

    if (
      runtime.status.state === "missing_credentials"
      || runtime.status.state === "disabled"
    ) {
      throw new Error(runtime.status.error ?? `App ${appId} is not available`);
    }

    const key = context.sessionKey ?? "default";
    if (scope === "session") {
      const failure = runtime.sessionFailures.get(key);
      if (failure && failure.failures >= 3 && this.now() < failure.nextRetryAt) {
        throw new Error(runtime.status.error ?? `App ${appId} is not available`);
      }
    }
    const workspace = context.workspace ?? null;
    const existing = runtime.sessions.get(key);
    if (existing) {
      const existingWorkspace = runtime.sessionWorkspaces.get(key) ?? null;
      if (workspace && workspace !== existingWorkspace) {
        const timer = runtime.idleTimers.get(key);
        if (timer) clearTimeout(timer);
        runtime.idleTimers.delete(key);
        runtime.sessions.delete(key);
        runtime.sessionWorkspaces.delete(key);
        await closeConnection(existing);
      } else {
        this.touchSession(runtime, key);
        return existing;
      }
    }

    const inFlight = runtime.sessionStarts.get(key);
    if (inFlight) return inFlight;

    const start = (async () => {
      let command: string | undefined;
      try {
        const appDataDir = this.appDataDir(runtime.entry);
        await mkdir(appDataDir, { recursive: true });
        const config = await this.prepareServerConfig(runtime.entry, appDataDir, workspace);
        command = config.command;
        const connection = await this.connect(appId, config);
        const raced = runtime.sessions.get(key);
        if (raced) {
          await closeConnection(connection);
          return raced;
        }
        runtime.sessions.set(key, connection);
        runtime.sessionWorkspaces.set(key, workspace);
        this.touchSession(runtime, key);
        if (!runtime.status.toolNames.length) {
          this.registerConnectionTools(runtime, connection);
        }
        runtime.sessionFailures.delete(key);
        runtime.status.state = "ready";
        runtime.status.error = null;
        runtime.failures = 0;
        runtime.nextRetryAt = 0;
        return connection;
      } catch (error) {
        const message = await this.failureMessage(runtime.entry, error, command);
        this.recordSessionFailure(runtime, key, error);
        runtime.status.error = message;
        throw new Error(message);
      }
    })();
    runtime.sessionStarts.set(key, start);
    try {
      return await start;
    } finally {
      runtime.sessionStarts.delete(key);
    }
  }

  async ensureSessionTools(context: AppSessionContext): Promise<void> {
    for (const runtime of this.apps.values()) {
      if (runtime.entry.manifest.server.scope !== "session") continue;
      if (
        runtime.status.state === "missing_credentials"
        || runtime.status.state === "disabled"
      ) {
        continue;
      }
      try {
        await this.sessionFor(runtime.entry.id, context);
      } catch (error) {
        this.logger.warn(`[apps] ${runtime.entry.id} failed to start session: ${errorMessage(error)}`);
      }
    }
  }

  async callTool(
    appId: string,
    toolName: string,
    args: Record<string, any>,
    context: AppSessionContext,
  ): Promise<any> {
    const runtime = this.requireVisibleRuntime(appId);
    const connection = await this.sessionFor(appId, context);
    return connection.session.callTool(
      toolName,
      args,
      runtime.entry.manifest.server.toolTimeout ?? 30,
    );
  }

  async readResource(appId: string, uri: string, context: AppSessionContext): Promise<any> {
    const runtime = this.requireVisibleRuntime(appId);
    const connection = await this.sessionFor(appId, context);
    return connection.session.readResource(
      uri,
      runtime.entry.manifest.server.toolTimeout ?? 30,
    );
  }

  /**
   * Reads a persisted view result back for the renderer.
   *
   * The path follows the current identity, so a view recorded under a different
   * organization resolves to `null` rather than to another organization's file.
   */
  async readViewResult(appId: string, viewId: string): Promise<any | null> {
    const runtime = this.requireVisibleRuntime(appId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(viewId)) {
      return null;
    }
    try {
      const raw = await readFile(
        path.join(this.appDataDir(runtime.entry), "views", viewId, "result.json"),
        "utf8",
      );
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  canAppMessage(appId: string): boolean {
    const runtime = this.apps.get(appId);
    return Boolean(runtime) && runtime!.entry.manifest.capabilities.appMessages === "allow";
  }

  canAppCallTool(appId: string, toolName: string): boolean {
    const runtime = this.apps.get(appId);
    if (!runtime) return false;
    const allowlist = runtime.entry.manifest.capabilities.appToolCalls;
    if (!allowlist.length) return false;
    const wrapped = sanitizeName(`mcp_${appId}_${toolName}`);
    return allowlist.includes(toolName) || allowlist.includes(wrapped);
  }

  async stop(): Promise<void> {
    await this.runLifecycle(() => this.teardownAll());
  }

  /**
   * Closes every connection and forgets the runtimes.
   *
   * Tools are unregistered here too: after a stop the model must not keep a tool
   * that no longer has a server behind it, and an identity switch is a stop whose
   * restart set is decided by the new identity.
   */
  private async teardownAll(): Promise<void> {
    for (const runtime of this.apps.values()) {
      for (const timer of runtime.idleTimers.values()) clearTimeout(timer);
      runtime.idleTimers.clear();
      this.unregisterRuntimeTools(runtime);
      if (runtime.global) {
        await closeConnection(runtime.global);
        runtime.global = null;
      }
      for (const connection of runtime.sessions.values()) {
        await closeConnection(connection);
      }
      runtime.sessions.clear();
    }
    this.apps.clear();
    this.hidden.clear();
    this.probations.clear();
  }

  /** Starts every app this identity may see; the rest are only remembered by id. */
  private async startAll(): Promise<void> {
    const visible: AppRegistryEntry[] = [];
    for (const entry of this.entries) {
      if (!this.isVisible(entry)) {
        this.hidden.add(entry.id);
        continue;
      }
      visible.push(entry);
    }
    await Promise.all(visible.map((entry) => this.startEntry(entry)));
  }

  private requireRuntime(appId: string): AppRuntime {
    const runtime = this.apps.get(appId);
    if (!runtime) throw new Error(`Unknown app: ${appId}`);
    return runtime;
  }

  /**
   * The only way in for callers outside this class.
   *
   * A hidden app is indistinguishable from a missing one on disk, so the error
   * says which case it is without revealing the app's manifest.
   */
  private requireVisibleRuntime(appId: string): AppRuntime {
    const runtime = this.apps.get(appId);
    if (runtime) return runtime;
    if (this.hidden.has(appId)) {
      throw new Error(`App ${appId} is not available for the signed-in account`);
    }
    throw new Error(`Unknown app: ${appId}`);
  }

  /**
   * `${APP_DATA}` for one app under the current identity.
   *
   * Only organization-scoped apps get the extra level: a wildcard app is the same
   * app for every organization, so isolating its data would make a user's notes
   * look deleted the moment they switch accounts. `dev` sources stay where they
   * were, because a developer's local checkout has no organization.
   */
  private appDataDir(entry: AppRegistryEntry): string {
    if (entry.source === "dev" || !isAppOrganizationScoped(entry.manifest.access)) {
      return path.join(this.roots.data, entry.id);
    }
    return path.join(this.roots.data, organizationDataSegment(this.identity), entry.id);
  }

  /**
   * Builds the message stored in `status.error` and shown in the app pane.
   *
   * The MCP client reports every crash as `Connection closed`, while the reason —
   * a Python traceback, a missing shared library — is on the child's stderr, which
   * we mirror to a file. Without the tail the UI has nothing actionable to show.
   */
  private async failureMessage(
    entry: AppRegistryEntry,
    error: unknown,
    command?: string,
  ): Promise<string> {
    const message = describeAppStartFailure(error, command);
    const logPath = appLogPath(this.roots, entry.id);
    const tail = await readAppLogTail(logPath);
    if (!tail) return message;
    return `${message}\n\n最近的错误输出：\n${tail}\n\n完整日志：${logPath}`;
  }

  private recordSessionFailure(runtime: AppRuntime, key: string, error: unknown): void {
    const failure = runtime.sessionFailures.get(key) ?? { failures: 0, nextRetryAt: 0 };
    failure.failures += 1;
    failure.nextRetryAt = this.now() + Math.min(60_000, 1000 * 2 ** failure.failures);
    runtime.sessionFailures.set(key, failure);
    this.logger.warn(`[apps] ${runtime.entry.id} session ${key} failed to start: ${errorMessage(error)}`);
  }

  private async startEntry(entry: AppRegistryEntry): Promise<void> {
    if (!this.isVisible(entry)) {
      this.hidden.add(entry.id);
      return;
    }
    const status: AppStatus = {
      id: entry.id,
      version: entry.version,
      source: entry.source,
      state: "discovered",
      error: null,
      toolNames: [],
      viewUris: (entry.manifest.ui?.resources ?? []).map((resource) => resource.uri),
    };
    const runtime: AppRuntime = {
      entry,
      status,
      store: new AppViewStore(this.appDataDir(entry)),
      global: null,
      sessions: new Map(),
      sessionStarts: new Map(),
      sessionWorkspaces: new Map(),
      idleTimers: new Map(),
      sessionFailures: new Map(),
      failures: 0,
      nextRetryAt: 0,
    };
    this.apps.set(entry.id, runtime);

    if (!semver.satisfies(VERSION, entry.manifest.engines.cuby)) {
      status.state = "failed";
      status.error = `requires Cuby ${entry.manifest.engines.cuby}`;
      return;
    }

    const missing = (entry.manifest.credentials ?? [])
      .filter((credential) => credential.required)
      .filter((credential) => !process.env[credential.key]);
    if (missing.length) {
      status.state = "missing_credentials";
      status.error = `Missing credentials: ${missing.map((credential) => credential.key).join(", ")}`;
      return;
    }

    status.state = "validated";
    if (entry.manifest.server.scope === "session") {
      status.state = "ready";
      return;
    }

    status.state = "starting";
    let command: string | undefined;
    try {
      const appDataDir = this.appDataDir(entry);
      await mkdir(appDataDir, { recursive: true });
      const config = await this.prepareServerConfig(entry, appDataDir, null);
      command = config.command;
      const connection = await this.connect(entry.id, config);
      runtime.global = connection;
      this.registerConnectionTools(runtime, connection);
      status.state = "ready";
    } catch (error) {
      status.state = "failed";
      status.error = await this.failureMessage(entry, error, command);
      this.logger.warn(`[apps] ${entry.id} failed to start: ${status.error}`);
    }
  }

  private registerConnectionTools(runtime: AppRuntime, connection: McpServerConnection): void {
    const { entry, status } = runtime;
    const enabledTools = new Set(entry.manifest.server.enabledTools ?? ["*"]);
    const allowAll = enabledTools.has("*");
    const timeout = entry.manifest.server.toolTimeout ?? 30;
    const appView = {
      appId: entry.id,
      store: runtime.store,
      prefersBorder: entry.manifest.ui?.prefersBorder,
      csp: entry.manifest.ui?.csp,
      capabilities: {
        openLinks: entry.manifest.capabilities.openLinks === true,
        downloads: entry.manifest.capabilities.downloads === true,
        appMessages: entry.manifest.capabilities.appMessages,
      },
      toolTimeout: timeout,
    };
    const resolveSession = entry.manifest.server.scope === "session"
      ? (context: any) => this.sessionFor(entry.id, {
          sessionKey: context?.sessionKey,
          workspace: context?.workspace,
        }).then((session) => session.session)
      : undefined;
    for (const toolDef of connection.tools) {
      const wrapped = sanitizeName(`mcp_${entry.id}_${toolDef.name}`);
      if (!allowAll && !enabledTools.has(toolDef.name) && !enabledTools.has(wrapped)) continue;
      const wrapper = new MCPToolWrapper(
        connection.session,
        entry.id,
        toolDef,
        timeout,
        undefined,
        connection.managed,
        appView,
        resolveSession,
      );
      this.registerTool(wrapper);
      status.toolNames.push(wrapper.name);
    }
  }

  private unregisterRuntimeTools(runtime: AppRuntime): void {
    for (const name of runtime.status.toolNames) {
      this.unregisterTool(name);
    }
    runtime.status.toolNames = [];
  }

  /**
   * Expands the manifest into a spawn config, proving the interpreter exists first.
   *
   * The probe is what turns `MCP error -32000: Connection closed` into "missing
   * runtime" or "needs Python 3.12". It runs before every spawn but is memoized
   * per app build: a session-scoped app would otherwise run `--version` again on
   * each new session.
   */
  private async prepareServerConfig(
    entry: AppRegistryEntry,
    appDataDir: string,
    sessionWorkspace: string | null,
  ): Promise<Record<string, any>> {
    const placeholders: Record<string, string> = {
      APP_ROOT: entry.path,
      APP_DATA: appDataDir,
      CUBY_USER_DATA: process.env.CUBY_USER_DATA?.trim() || path.dirname(this.roots.data),
      ...(entry.manifest.server.scope === "session"
        && entry.manifest.capabilities.workspace !== "none"
        ? { SESSION_WORKSPACE: sessionWorkspace ?? "" }
        : {}),
    };
    const expand = (value: string): string =>
      value.replace(/\$\{([A-Z_]+)\}/g, (_match, name: string) => placeholders[name] ?? "");

    const resolved = resolveServerCommand({ manifest: entry.manifest, appRoot: entry.path });
    const usable = await this.probeRuntime(entry, resolved);

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(entry.manifest.server.env ?? {})) {
      env[key] = expand(value);
    }
    for (const credential of entry.manifest.credentials ?? []) {
      const value = process.env[credential.key];
      if (value) env[credential.key] = value;
    }

    return {
      transport: entry.manifest.server.transport,
      command: usable.command,
      // Read by `connectMcpServer`: it pipes the child's stderr into this file.
      appLogFile: appLogPath(this.roots, entry.id),
      args: (entry.manifest.server.args ?? []).map(expand),
      ...(entry.manifest.server.cwd ? { cwd: expand(entry.manifest.server.cwd) } : {}),
      env,
    };
  }

  private probeRuntime(
    entry: AppRegistryEntry,
    resolved: ReturnType<typeof resolveServerCommand>,
  ): Promise<{ command: string; version: string | null }> {
    // The key includes the version: an upgrade replaces the directory, and a
    // cached "usable" result for the old build would let the new one spawn blind.
    const key = `${entry.id}@${entry.version}@${resolved.command}`;
    const cached = this.probations.get(key);
    if (cached) return cached;
    const task = assertRuntimeUsable({
      manifest: entry.manifest,
      resolved,
      appRoot: entry.path,
    });
    this.probations.set(key, task);
    // A failed probe must not be remembered: the user may install the missing
    // runtime and retry without restarting the host.
    task.catch(() => this.probations.delete(key));
    return task;
  }

  private touchSession(runtime: AppRuntime, key: string): void {
    const existing = runtime.idleTimers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      runtime.idleTimers.delete(key);
      const connection = runtime.sessions.get(key);
      runtime.sessions.delete(key);
      void closeConnection(connection);
    }, SESSION_IDLE_MS);
    timer.unref?.();
    runtime.idleTimers.set(key, timer);
  }
}
