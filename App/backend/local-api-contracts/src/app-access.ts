import { z } from "zod";

/**
 * Which signed-in organizations may see an app.
 *
 * `["*"]` (or omitting `access`) means every signed-in user; a list of names
 * means only those organizations. The wildcard is matched by string, not
 * expanded, so an organization literally named `*` would be indistinguishable —
 * `parseAppManifest` rejects mixing `*` with other entries to keep the intent
 * readable.
 *
 * Matching is by name rather than by the instance's numeric id: the id is
 * numbered per deployment, so it cannot be written into a manifest that ships
 * to every instance. The trade-off is that renaming an organization hides the
 * app until the manifest is updated.
 */
export const AppAccessSchema = z.object({
  organizations: z.array(z.string().min(1).max(64)).max(32),
}).strict();
export type AppAccess = z.infer<typeof AppAccessSchema>;

/** Case- and whitespace-insensitive form used for every comparison. */
export function normalizeOrganizationName(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Whether an app is visible to the given organization.
 *
 * An anonymous or organization-less caller only sees wildcard apps: the
 * failure mode is "hidden", never "everything visible".
 */
export function isAppVisibleToOrganization(
  access: AppAccess | undefined,
  organizationName: string | null | undefined,
): boolean {
  const organizations = access?.organizations ?? ["*"];
  if (organizations.includes("*")) return true;
  const current = normalizeOrganizationName(organizationName);
  if (!current) return false;
  return organizations.some((organization) => normalizeOrganizationName(organization) === current);
}

/**
 * The signed-in identity the desktop hands to the agent process.
 *
 * The agent cannot read the account row itself, so this is a claim that crossed
 * a process boundary. It is validated here for shape only: a payload that parses
 * is still trusted to the same degree as whoever sent it, and the agent degrades
 * anything it cannot parse to anonymous (hidden, not wide open).
 */
export const AppIdentityPayloadSchema = z.object({
  signedIn: z.boolean(),
  username: z.string().max(320).nullish(),
  organizationName: z.string().max(64).nullish(),
}).strict();
export type AppIdentityPayload = z.infer<typeof AppIdentityPayloadSchema>;

/**
 * `POST /api/apps` body.
 *
 * Identity and the list travel in the same round trip on purpose: two calls
 * would let the sidebar render against the previous identity, which is exactly
 * the state where an app is listed but no longer openable.
 */
export const AppListRequestSchema = z.object({
  identity: AppIdentityPayloadSchema.optional(),
}).strict();
export type AppListRequest = z.infer<typeof AppListRequestSchema>;

/**
 * Whether the app's on-disk data must be kept apart per organization.
 *
 * Wildcard apps are equivalent for every organization, so isolating them would
 * only make a user's data look deleted when they switch accounts. Only
 * organization-scoped apps get the extra directory level.
 */
export function isAppOrganizationScoped(access: AppAccess | undefined): boolean {
  const organizations = access?.organizations ?? ["*"];
  return !organizations.includes("*");
}
