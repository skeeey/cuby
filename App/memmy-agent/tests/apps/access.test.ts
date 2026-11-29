import { describe, expect, it } from "vitest";
import {
  AppListRequestSchema,
  isAppOrganizationScoped,
  isAppVisibleToOrganization,
  parseAppManifest,
} from "@memmy/local-api-contracts";

const base = {
  schemaVersion: 1,
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  engines: { cuby: ">=0.0.1" },
  server: { transport: "stdio", command: "node", args: ["server.mjs"] },
  capabilities: { appToolCalls: [], appMessages: false },
};

describe("isAppVisibleToOrganization", () => {
  it("treats a missing access block as visible to everyone, including anonymous users", () => {
    expect(isAppVisibleToOrganization(undefined, "yeebo")).toBe(true);
    expect(isAppVisibleToOrganization(undefined, null)).toBe(true);
    expect(isAppVisibleToOrganization({ organizations: ["*"] }, null)).toBe(true);
  });

  it("matches a named organization after trimming and case-folding", () => {
    const access = { organizations: ["yeebo"] };
    expect(isAppVisibleToOrganization(access, "yeebo")).toBe(true);
    expect(isAppVisibleToOrganization(access, "  Yeebo ")).toBe(true);
    expect(isAppVisibleToOrganization({ organizations: [" Yeebo "] }, "yeebo")).toBe(true);
  });

  it("hides the app from another organization", () => {
    expect(isAppVisibleToOrganization({ organizations: ["yeebo"] }, "acme")).toBe(false);
  });

  it("hides organization-scoped apps from anonymous users", () => {
    const access = { organizations: ["yeebo"] };
    expect(isAppVisibleToOrganization(access, null)).toBe(false);
    expect(isAppVisibleToOrganization(access, "")).toBe(false);
  });

  it("hides an app whose list is empty", () => {
    expect(isAppVisibleToOrganization({ organizations: [] }, "yeebo")).toBe(false);
  });
});

describe("isAppOrganizationScoped", () => {
  it("scopes only apps that name organizations", () => {
    expect(isAppOrganizationScoped(undefined)).toBe(false);
    expect(isAppOrganizationScoped({ organizations: ["*"] })).toBe(false);
    expect(isAppOrganizationScoped({ organizations: ["yeebo"] })).toBe(true);
    expect(isAppOrganizationScoped({ organizations: [] })).toBe(true);
  });
});

describe("manifest access validation", () => {
  it("accepts a named organization list", () => {
    const manifest = parseAppManifest({ ...base, access: { organizations: ["yeebo", "acme"] } });
    expect(manifest.access?.organizations).toEqual(["yeebo", "acme"]);
  });

  it("rejects the wildcard mixed with names", () => {
    expect(() => parseAppManifest({ ...base, access: { organizations: ["*", "yeebo"] } }))
      .toThrow(/"\*" already matches every organization/);
  });

  it("rejects unknown access keys and empty organization names", () => {
    expect(() => parseAppManifest({ ...base, access: { organizations: ["yeebo"], users: ["a"] } }))
      .toThrow();
    expect(() => parseAppManifest({ ...base, access: { organizations: [""] } })).toThrow();
  });
});

describe("app list request body", () => {
  it("accepts an absent identity, so a plain list still works", () => {
    expect(AppListRequestSchema.parse({})).toEqual({});
  });

  it("accepts a signed-in identity with a non-ASCII organization name", () => {
    const identity = { signedIn: true, username: "a@b.c", organizationName: "约宝" };
    expect(AppListRequestSchema.parse({ identity }).identity).toEqual(identity);
  });

  it("rejects a body whose identity is the wrong shape", () => {
    // A typo must not silently become "anonymous": that hides every scoped app
    // and looks like the app disappeared, so the caller gets a 400 instead.
    expect(() => AppListRequestSchema.parse({ identity: { signedIn: "yes" } })).toThrow();
    expect(() => AppListRequestSchema.parse({ identity: { organizationName: "yeebo" } })).toThrow();
  });
});
