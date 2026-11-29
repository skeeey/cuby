import { describe, expect, it, vi } from "vitest";
import type { AppIdentityPayload } from "@memmy/local-api-contracts";
import { appsActions } from "../app-actions.js";

describe("app identity", () => {
  it("treats a signed-out account as anonymous", () => {
    expect(appsActions.identityForAccount({ userId: null, username: null, organizationName: null }))
      .toEqual({ signedIn: false, username: null, organizationName: null });
  });

  it("carries the username and organization of a signed-in account", () => {
    expect(appsActions.identityForAccount({ userId: "u1", username: "a@b.c", organizationName: "yeebo" }))
      .toEqual({ signedIn: true, username: "a@b.c", organizationName: "yeebo" });
  });

  it("counts a session with only a username as signed in", () => {
    // cuberouter sessions reach the renderer with a username first; requiring a
    // userId would keep organization-scoped apps hidden after a real login.
    expect(appsActions.identityForAccount({ userId: null, username: "a@b.c", organizationName: "yeebo" }).signedIn)
      .toBe(true);
  });

  it("hands the identity to the client on every load", async () => {
    const identity: AppIdentityPayload = { signedIn: true, username: null, organizationName: "yeebo" };
    const listApps = vi.fn(async () => []);
    const dispatch = vi.fn();

    await appsActions.loadApps({ listApps }, dispatch, identity);

    expect(listApps).toHaveBeenCalledWith(identity);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
});
