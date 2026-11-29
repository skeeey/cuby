/**
 * Normalized app context carried by an app-panel message.
 *
 * `appId` is required. Everything else is optional: `name` is the human-facing
 * label the panel used, `viewId` names the mounted view, and `view` is an
 * app-defined snapshot of what the user is looking at (selection, filters,
 * current month, ...). The snapshot is a hint for one turn, not persisted state
 * the agent should reason about later.
 */
export type WebuiAppContext = {
  appId: string;
  name?: string;
  viewId?: string;
  view?: Record<string, unknown>;
  /** True when the snapshot had to be compacted to fit the prompt budget. */
  viewTruncated?: boolean;
};

/**
 * Snapshots are prompt text, one per panel message. Past this size the payload
 * is compacted (long lists shortened, long strings clipped) rather than dropped:
 * a truncated but well-formed snapshot still answers "which one did you mean",
 * while nothing at all leaves the model guessing.
 */
export const MAX_APP_VIEW_CONTEXT_CHARS = 2000;

/**
 * Successive reductions applied until the snapshot fits. Keys are always kept so
 * the shape the app chose survives; only list lengths and string bodies shrink.
 *
 * Strings are clipped only when they sit inside an array: a long list is a list
 * of the same thing and its first entries still answer "which one", while a
 * single oversized top-level string is usually a document the app should have
 * summarised instead — clipping it would hand the model a sentence fragment.
 */
const COMPACTION_LEVELS = [
  { arrayItems: 10, stringChars: 120 },
  { arrayItems: 5, stringChars: 80 },
  { arrayItems: 3, stringChars: 50 },
] as const;

/** Keys that would rewire the prototype if assigned through `out[key] = ...`. */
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

function normalizeAppViewSnapshot(
  value: unknown,
): { view: Record<string, unknown>; truncated: boolean } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  let plain: unknown;
  try {
    // Round trip so only JSON data survives: prototypes, getters and cycles
    // from an untrusted app cannot reach the prompt.
    plain = JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
  if (!plain || typeof plain !== "object" || Array.isArray(plain)) return null;
  const serialized = JSON.stringify(plain);
  if (serialized.length <= MAX_APP_VIEW_CONTEXT_CHARS) {
    return { view: plain as Record<string, unknown>, truncated: false };
  }
  for (const limits of COMPACTION_LEVELS) {
    const compacted = limitNode(plain, limits, false) as Record<string, unknown>;
    if (JSON.stringify(compacted).length <= MAX_APP_VIEW_CONTEXT_CHARS) {
      return { view: compacted, truncated: true };
    }
  }
  // Pathological shapes (hundreds of keys) cannot be shrunk without losing the
  // structure the app meant to describe; drop it and keep appId/viewId.
  return null;
}

/** Returns a trimmed app context, or null when the value has no usable app id. */
export function normalizeWebuiAppContext(value: unknown): WebuiAppContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const appId = typeof (value as any).appId === "string" ? (value as any).appId.trim() : "";
  if (!appId) return null;
  const name = typeof (value as any).name === "string" ? (value as any).name.trim() : "";
  const viewId = typeof (value as any).viewId === "string" ? (value as any).viewId.trim() : "";
  const snapshot = normalizeAppViewSnapshot((value as any).view);
  return {
    appId,
    ...(name ? { name } : {}),
    ...(viewId ? { viewId } : {}),
    ...(snapshot ? { view: snapshot.view } : {}),
    ...(snapshot?.truncated ? { viewTruncated: true } : {}),
  };
}

/**
 * Runtime context lines for a chat that is bound to an app page.
 *
 * The host panel is app-scoped, but the agent does not otherwise know which
 * app the user is looking at. Passing this along with each panel message lets
 * the model prefer the app's own tools without changing the global tool list.
 *
 * When the app also reports its view state, the same lines tell the model what
 * "this one" means. Without them the model can only guess from the transcript,
 * which is where references like "the third note" used to break.
 */
export function appContextRuntimeLines(metadata: Record<string, any> | null | undefined): string[] {
  const context = normalizeWebuiAppContext(metadata?.webui_app_context);
  if (!context) return [];
  const { appId } = context;
  const name = context.name ?? appId;
  const lines = [
    `Active Cuby app: ${name} (${appId}). For requests about this app, prefer its tools (names starting with mcp_${appId}_) and do not reinterpret app or note content as reminders.`,
  ];
  if (context.viewId || context.view) {
    const viewLabel = context.viewId ? `view ${context.viewId}` : "an app view";
    lines.push(
      `The user is looking at ${name} ${viewLabel}. Resolve references like "this one" or "the selected item" from the state below, not from earlier messages.`,
    );
  }
  if (context.view) {
    lines.push(
      `App view state (JSON, app-defined keys, snapshot taken when this message was sent): ${JSON.stringify(context.view)}`,
    );
    if (context.viewTruncated) {
      lines.push(
        "The snapshot above was shortened to fit the prompt budget (long lists and strings cut); prefer the app's own total fields over counting entries.",
      );
    }
  }
  return lines;
}
