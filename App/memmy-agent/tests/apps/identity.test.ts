import { describe, expect, it } from "vitest";
import {
  ANONYMOUS_IDENTITY,
  organizationDataSegment,
  parseAppIdentity,
  readAppIdentityFromEnv,
  sameAppIdentity,
} from "../../src/apps/identity.js";

describe("parseAppIdentity", () => {
  it("keeps a signed-in organization", () => {
    expect(parseAppIdentity({ signedIn: true, username: "ann", organizationName: "yeebo" }))
      .toEqual({ signedIn: true, username: "ann", organizationName: "yeebo" });
  });

  it("degrades anything unusable to anonymous", () => {
    expect(parseAppIdentity(null)).toBe(ANONYMOUS_IDENTITY);
    expect(parseAppIdentity("yeebo")).toBe(ANONYMOUS_IDENTITY);
    expect(parseAppIdentity([])).toBe(ANONYMOUS_IDENTITY);
    expect(parseAppIdentity({ signedIn: false })).toEqual({
      signedIn: false, username: null, organizationName: null,
    });
  });

  it("infers signed-in from a username even when the flag is absent", () => {
    expect(parseAppIdentity({ username: "ann" }).signedIn).toBe(true);
  });
});

describe("readAppIdentityFromEnv", () => {
  it("reads the injected JSON", () => {
    expect(readAppIdentityFromEnv({ CUBY_ACCOUNT_IDENTITY: '{"signedIn":true,"organizationName":"yeebo"}' }))
      .toEqual({ signedIn: true, username: null, organizationName: "yeebo" });
  });

  it("fails closed on missing or unparsable values", () => {
    expect(readAppIdentityFromEnv({})).toBe(ANONYMOUS_IDENTITY);
    expect(readAppIdentityFromEnv({ CUBY_ACCOUNT_IDENTITY: "{not json" })).toBe(ANONYMOUS_IDENTITY);
  });
});

describe("sameAppIdentity", () => {
  it("ignores case and padding in names", () => {
    expect(sameAppIdentity(
      { signedIn: true, username: "Ann", organizationName: " Yeebo " },
      { signedIn: true, username: "ann", organizationName: "yeebo" },
    )).toBe(true);
  });

  it("detects an organization switch", () => {
    expect(sameAppIdentity(
      { signedIn: true, username: "ann", organizationName: "yeebo" },
      { signedIn: true, username: "ann", organizationName: "acme" },
    )).toBe(false);
  });
});

describe("organizationDataSegment", () => {
  it("uses the normalized name", () => {
    expect(organizationDataSegment({ signedIn: true, username: null, organizationName: " Yeebo " })).toBe("yeebo");
    expect(organizationDataSegment({ signedIn: true, username: null, organizationName: "财务部" })).toBe("财务部");
  });

  it("falls back to a single anonymous segment", () => {
    expect(organizationDataSegment(ANONYMOUS_IDENTITY)).toBe("_unset");
    expect(organizationDataSegment({ signedIn: true, username: "ann", organizationName: "   " })).toBe("_unset");
  });

  it("cannot escape the app-data root", () => {
    expect(organizationDataSegment({ signedIn: true, username: null, organizationName: "../../x" }))
      .toBe(".._.._x");
    expect(organizationDataSegment({ signedIn: true, username: null, organizationName: ".." }))
      .toBe("_dot_");
    expect(organizationDataSegment({ signedIn: true, username: null, organizationName: "/etc/passwd" }))
      .toBe("_etc_passwd");
  });

  it("caps the segment length", () => {
    const segment = organizationDataSegment({
      signedIn: true, username: null, organizationName: "a".repeat(120),
    });
    expect(segment).toHaveLength(64);
  });
});
