import { normalizeOrganizationName } from "@memmy/local-api-contracts";

/**
 * Who the agent believes is signed in.
 *
 * The agent is a separate process from the backend that owns the account row, so
 * this value is injected, never inferred. It must not be read from a renderer
 * request: `/api/apps` is a direct connection to the agent, and anything a local
 * renderer can send, a local user can forge. An unparsable value degrades to the
 * anonymous identity — the failure mode is "hide organization-scoped apps",
 * never "show everything".
 */
export type AppIdentity = {
  signedIn: boolean;
  username: string | null;
  organizationName: string | null;
};

export const ANONYMOUS_IDENTITY: AppIdentity = Object.freeze({
  signedIn: false,
  username: null,
  organizationName: null,
});

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Normalizes whatever crossed the process boundary into an identity. */
export function parseAppIdentity(value: unknown): AppIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return ANONYMOUS_IDENTITY;
  const record = value as Record<string, unknown>;
  const organizationName = optionalString(record.organizationName);
  const username = optionalString(record.username);
  const signedIn = record.signedIn === true || Boolean(organizationName || username);
  return { signedIn, username, organizationName };
}

/**
 * Reads the identity the desktop injected at spawn time.
 *
 * Login, logout, and organization switches happen after the agent has started,
 * so this is only the initial value; `AppManager.applyIdentity` takes the later
 * ones over the runtime-control channel.
 */
export function readAppIdentityFromEnv(env: NodeJS.ProcessEnv = process.env): AppIdentity {
  const raw = env.CUBY_ACCOUNT_IDENTITY?.trim();
  if (!raw) return ANONYMOUS_IDENTITY;
  try {
    return parseAppIdentity(JSON.parse(raw));
  } catch {
    return ANONYMOUS_IDENTITY;
  }
}

export function sameAppIdentity(left: AppIdentity, right: AppIdentity): boolean {
  return left.signedIn === right.signedIn
    && normalizeOrganizationName(left.username) === normalizeOrganizationName(right.username)
    && normalizeOrganizationName(left.organizationName) === normalizeOrganizationName(right.organizationName);
}

/**
 * The directory level that separates one organization's app data from another's.
 *
 * Organization names are external input, so the segment is rebuilt rather than
 * escaped: path separators and anything outside letters, digits, dot, dash and
 * underscore collapse to `_`, and a segment that is all dots becomes `_dot_`.
 * `"../../x"` therefore lands inside the app-data root instead of above it.
 */
export function organizationDataSegment(identity: AppIdentity): string {
  const normalized = normalizeOrganizationName(identity.organizationName);
  if (!normalized) return "_unset";
  const segment = normalized
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .slice(0, 64);
  if (!segment || /^\.+$/.test(segment)) return "_dot_";
  return segment;
}
