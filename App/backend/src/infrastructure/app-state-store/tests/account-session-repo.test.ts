/** Account session repo tests. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAppStateStore } from "../index.js";

let tempDir: string | undefined;

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

describe("account session repository", () => {
  it("tracks send-code timestamps by hashed identifier before login", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.markCodeSent("email:hello@example.com", "2026-06-02T10:00:00.000Z");
    const same = store.repositories.accountSession.getLastCodeSentAt("email:hello@example.com");
    const other = store.repositories.accountSession.getLastCodeSentAt("phone:13800138000");
    const rows = store.db.prepare("SELECT * FROM verification_code_throttle").all() as Record<string, unknown>[];
    store.close();

    expect(same).toBe("2026-06-02T10:00:00.000Z");
    expect(other).toBeNull();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("hello@example.com");
    expect(rows[0]?.channel).toBe("email");
  });

  it("keeps the cuberouter username and organization across reads", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      profile: {
        userId: "7",
        email: null,
        phoneNumber: null,
        nickname: "Alice",
        avatarUrl: null,
        planType: null,
        hasFinishedGuide: null,
        region: null,
        registeredAt: null,
        identityProvider: "cuberouter",
        username: "alice@yeebo.com.cn",
        organizationName: "yeebo",
        rawProfile: {
          username: "alice@yeebo.com.cn",
          displayName: "Alice",
          organizationName: "yeebo"
        }
      },
      uuid: "cuberouter:7",
      cloudUuid: "jwt-1",
      authChannel: "cuberouter"
    });

    const session = store.repositories.accountSession.get();
    store.close();

    expect(session).toMatchObject({
      authenticated: true,
      profile: {
        identityProvider: "cuberouter",
        username: "alice@yeebo.com.cn",
        organizationName: "yeebo"
      }
    });
  });

  it("round-trips the rotating cuberouter credential without disturbing the account uuid", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      profile: {
        userId: "7",
        email: null,
        phoneNumber: null,
        nickname: "Alice",
        avatarUrl: null,
        planType: null,
        hasFinishedGuide: null,
        region: null,
        registeredAt: null,
        identityProvider: "cuberouter",
        username: "alice@yeebo.com.cn",
        organizationName: "yeebo",
        rawProfile: { username: "alice@yeebo.com.cn", displayName: "Alice", organizationName: "yeebo" }
      },
      uuid: "cuberouter:7",
      cloudUuid: "jwt-login-time",
      authChannel: "cuberouter"
    });

    // A session logged in before this existed carries no renewable credential yet.
    expect(store.repositories.accountSession.getCuberouterCredential()).toBeNull();

    store.repositories.accountSession.setCuberouterCredential({
      accessToken: "jwt-renewed",
      accessExpiresAt: 1790456789,
      refreshToken: "rt-1"
    });

    expect(store.repositories.accountSession.getCuberouterCredential()).toEqual({
      accessToken: "jwt-renewed",
      accessExpiresAt: 1790456789,
      refreshToken: "rt-1"
    });
    // The login-time credential is the account's identity, so renewing must not move it.
    expect(store.repositories.accountSession.getCloudUuid()).toBe("jwt-login-time");

    const secrets = store.db.prepare("SELECT * FROM secret_store").all() as Record<string, unknown>[];
    store.close();

    expect(JSON.stringify(secrets)).not.toContain("rt-1");
    expect(JSON.stringify(secrets)).not.toContain("jwt-renewed");
  });

  it("drops the stored cuberouter credential without touching the account", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      profile: {
        userId: "7",
        email: null,
        phoneNumber: null,
        nickname: "Alice",
        avatarUrl: null,
        planType: null,
        hasFinishedGuide: null,
        region: null,
        registeredAt: null,
        identityProvider: "cuberouter",
        username: "alice@yeebo.com.cn",
        organizationName: "yeebo",
        rawProfile: { username: "alice@yeebo.com.cn", displayName: "Alice", organizationName: "yeebo" }
      },
      uuid: "cuberouter:7",
      cloudUuid: "jwt-login-time",
      authChannel: "cuberouter"
    });
    store.repositories.accountSession.setCuberouterCredential({
      accessToken: "jwt-renewed",
      accessExpiresAt: 1790456789,
      refreshToken: "rt-1"
    });

    store.repositories.accountSession.clearCuberouterCredential();

    expect(store.repositories.accountSession.getCuberouterCredential()).toBeNull();
    expect(store.repositories.accountSession.getCloudUuid()).toBe("jwt-login-time");
    expect(store.repositories.accountSession.get().authenticated).toBe(true);
    store.close();
  });

  it("stores cloud accounts by uuid and switches the active account", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    const session = store.repositories.accountSession.upsert({
      profile: {
        userId: "user-1",
        email: "hello@example.com",
        phoneNumber: null,
        nickname: "hello",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-02T10:00:00.000Z",
        rawProfile: {
          id: "user-1",
          email: "hello@example.com",
          userName: "hello",
          createdAt: "2026-06-02T10:00:00.000Z"
        }
      },
      uuid: "cloud-account-a",
      cloudUuid: "cloud.login.uuid.a"
    });
    const updated = store.repositories.accountSession.upsert({
      profile: {
        userId: "user-1",
        email: "hello@example.com",
        phoneNumber: null,
        nickname: "Memmy User",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: true,
        region: null,
        registeredAt: null,
        rawProfile: {
          id: "user-1",
          email: "hello@example.com",
          userName: "Memmy User"
        }
      }
    });
    store.repositories.accountSession.upsert({
      profile: {
        userId: "user-2",
        email: "other@example.com",
        phoneNumber: null,
        nickname: "Other User",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-03T10:00:00.000Z",
        rawProfile: {
          id: "user-2",
          email: "other@example.com",
          userName: "Other User"
        }
      },
      uuid: "cloud-account-b"
    });
    const activeB = store.repositories.accountSession.get();
    store.repositories.accountSession.upsert({
      profile: {
        userId: "user-1",
        email: "hello@example.com",
        phoneNumber: null,
        nickname: "Memmy User",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: true,
        region: null,
        registeredAt: null,
        rawProfile: {
          id: "user-1",
          email: "hello@example.com",
          userName: "Memmy User"
        }
      },
      uuid: "cloud-account-a"
    });
    const row = store.db.prepare("SELECT * FROM cloud_accounts WHERE uuid = ?").get("cloud-account-a") as Record<string, unknown>;
    const activeUuid = store.db.prepare("SELECT active_uuid FROM app_settings WHERE id = 'default'").get() as { active_uuid: string | null };
    const storedUuid = store.secretStore.get("account:cloud-account-a:cloud-uuid");
    const reloaded = store.repositories.accountSession.get();
    const activeCloudUuid = store.repositories.accountSession.getCloudUuid();

    store.db.prepare("UPDATE app_settings SET active_uuid = NULL WHERE id = 'default'").run();
    const localModeSession = store.repositories.accountSession.get();
    const fallbackCloudUuid = store.repositories.accountSession.getLatestCloudUuid();
    const accountAAfterClear = store.db.prepare("SELECT uuid FROM cloud_accounts WHERE uuid = ?").get("cloud-account-a");
    store.close();

    expect(session).toMatchObject({
      authenticated: true,
      isNewUser: true,
      profile: {
        userId: "user-1",
        nickname: "hello",
        registeredAt: "2026-06-02T10:00:00.000Z"
      }
    });
    expect(updated).toMatchObject({
      authenticated: true,
      profile: {
        nickname: "Memmy User",
        registeredAt: "2026-06-02T10:00:00.000Z"
      }
    });
    expect(activeB).toMatchObject({
      authenticated: true,
      profile: {
        userId: "user-2",
        email: "other@example.com"
      }
    });
    expect(reloaded).toMatchObject({
      authenticated: true,
      profile: {
        userId: "user-1",
        registeredAt: "2026-06-02T10:00:00.000Z"
      }
    });
    expect(row.registered_at).toBe("2026-06-02T10:00:00.000Z");
    expect(JSON.stringify(session)).not.toContain("cloud-account-a");
    expect(activeUuid.active_uuid).toBe("cloud-account-a");
    expect(row.cloud_uuid_ref).toBe("account:cloud-account-a:cloud-uuid");
    expect(storedUuid).toBe("cloud.login.uuid.a");
    expect(activeCloudUuid).toBe("cloud.login.uuid.a");
    expect(localModeSession).toEqual({ authenticated: false });
    expect(fallbackCloudUuid).toBe("cloud.login.uuid.a");
    expect(accountAAfterClear).toBeDefined();
  });

  it("uses cloud new-user flag instead of local first-seen heuristic", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    const session = store.repositories.accountSession.upsert({
      profile: {
        userId: "registered-user-1",
        email: "registered@example.com",
        phoneNumber: null,
        nickname: "registered",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-02T10:00:00.000Z",
        rawProfile: {
          id: "registered-user-1",
          email: "registered@example.com",
          userName: "registered"
        }
      },
      isNewUser: false,
      uuid: "registered-user-1",
      cloudUuid: "cloud.login.uuid"
    });
    store.close();

    expect(session).toMatchObject({
      authenticated: true,
      isNewUser: false,
      profile: {
        userId: "registered-user-1",
        email: "registered@example.com"
      }
    });
  });

  it("activates only an existing account whose encrypted cloud uuid matches", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      profile: {
        userId: "user-1",
        email: "hello@example.com",
        phoneNumber: null,
        nickname: "hello",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-02T10:00:00.000Z",
        rawProfile: {
          id: "user-1",
          email: "hello@example.com",
          userName: "hello"
        }
      },
      uuid: "cloud-account-a",
      cloudUuid: "cloud.login.uuid.a"
    });
    store.repositories.accountSession.upsert({
      profile: {
        userId: "user-2",
        email: "other@example.com",
        phoneNumber: null,
        nickname: "other",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-03T10:00:00.000Z",
        rawProfile: {
          id: "user-2",
          email: "other@example.com",
          userName: "other"
        }
      },
      uuid: "cloud-account-b",
      cloudUuid: "cloud.login.uuid.b"
    });

    expect(store.repositories.accountSession.activateByCloudUuid("cloud.login.uuid.a")).toBe(true);
    const activeA = store.db.prepare("SELECT active_uuid FROM app_settings WHERE id = 'default'").get() as { active_uuid: string | null };
    const sessionA = store.repositories.accountSession.get();

    expect(store.repositories.accountSession.activateByCloudUuid("missing-cloud-login-uuid")).toBe(false);
    const activeMissing = store.db.prepare("SELECT active_uuid FROM app_settings WHERE id = 'default'").get() as { active_uuid: string | null };
    const fabricatedAccount = store.db.prepare("SELECT uuid FROM cloud_accounts WHERE uuid = ?").get("missing-cloud-login-uuid");
    store.close();

    expect(activeA.active_uuid).toBe("cloud-account-a");
    expect(sessionA).toMatchObject({
      authenticated: true,
      profile: {
        userId: "user-1"
      }
    });
    expect(activeMissing.active_uuid).toBe("cloud-account-a");
    expect(fabricatedAccount).toBeUndefined();
  });

  it("clears only the session whose cloud uuid is still active", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });
    store.repositories.accountSession.upsert({
      profile: {
        userId: "user-1",
        email: "hello@example.com",
        phoneNumber: null,
        nickname: "hello",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: null,
        rawProfile: { id: "user-1" }
      },
      uuid: "cloud-account-a",
      cloudUuid: "cloud.login.uuid.a"
    });

    expect(store.repositories.accountSession.clearIfCloudUuid("cloud.login.uuid.b")).toBe(false);
    expect(store.repositories.accountSession.get()).toMatchObject({ authenticated: true });
    expect(store.repositories.accountSession.clearIfCloudUuid("cloud.login.uuid.a")).toBe(true);
    expect(store.repositories.accountSession.get()).toEqual({ authenticated: false });
    store.close();
  });

  it("infers a legacy login channel only from one unambiguous bound contact", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });
    const createProfile = (input: { userId: string; email: string | null; phoneNumber: string | null }) => ({
      ...input,
      nickname: input.userId,
      avatarUrl: null,
      planType: "free",
      hasFinishedGuide: false,
      region: null,
      registeredAt: "2026-06-02T10:00:00.000Z",
      rawProfile: {
        id: input.userId,
        ...(input.email ? { email: input.email } : {}),
        ...(input.phoneNumber ? { phoneNumber: input.phoneNumber } : {})
      }
    });

    store.repositories.accountSession.upsert({
      profile: createProfile({ userId: "legacy-email", email: "legacy@example.com", phoneNumber: null }),
      uuid: "legacy-email",
      cloudUuid: "legacy.email.credential"
    });
    expect(store.repositories.accountSession.getAuthChannel()).toBe("email");

    store.repositories.accountSession.upsert({
      profile: createProfile({ userId: "legacy-phone", email: null, phoneNumber: "13800138000" }),
      uuid: "legacy-phone",
      cloudUuid: "legacy.phone.credential"
    });
    expect(store.repositories.accountSession.getAuthChannel()).toBe("phone");

    store.repositories.accountSession.upsert({
      profile: createProfile({ userId: "legacy-ambiguous", email: "both@example.com", phoneNumber: "13800138000" }),
      uuid: "legacy-ambiguous",
      cloudUuid: "legacy.ambiguous.credential"
    });
    expect(store.repositories.accountSession.getAuthChannel()).toBeNull();
    store.close();
  });

  it("uses the persisted login channel instead of inferring from bound contact fields", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      profile: {
        userId: "user-both",
        email: "both@example.com",
        phoneNumber: "13800138000",
        nickname: "both",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-02T10:00:00.000Z",
        rawProfile: { id: "user-both", email: "both@example.com", phoneNumber: "13800138000" }
      },
      uuid: "cloud-account-both",
      cloudUuid: "cloud.login.uuid.both",
      authChannel: "email"
    });

    expect(store.repositories.accountSession.getAuthChannel()).toBe("email");
    store.repositories.accountSession.clear();
    expect(store.repositories.accountSession.activateByCloudUuid("cloud.login.uuid.both", "phone")).toBe(false);
    expect(store.repositories.accountSession.get()).toEqual({ authenticated: false });
    expect(store.repositories.accountSession.activateByCloudUuid("cloud.login.uuid.both", "email")).toBe(true);
    store.close();
  });

  it("round-trips a cuberouter identity and channel", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      uuid: "cuberouter:7",
      cloudUuid: "jwt-1",
      authChannel: "cuberouter",
      profile: {
        userId: "7",
        email: null,
        phoneNumber: null,
        nickname: "Alice",
        avatarUrl: null,
        planType: null,
        hasFinishedGuide: null,
        region: null,
        registeredAt: null,
        identityProvider: "cuberouter",
        rawProfile: {}
      }
    });

    expect(store.repositories.accountSession.getAuthChannel()).toBe("cuberouter");
    expect(store.repositories.accountSession.get().profile.identityProvider).toBe("cuberouter");
    expect(store.repositories.accountSession.getCloudUuid()).toBe("jwt-1");
    store.close();
  });

  it("repairs missing phone column from raw cloud profile", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    store.repositories.accountSession.upsert({
      profile: {
        userId: "phone-user-1",
        email: null,
        phoneNumber: null,
        nickname: "喜乐松鼠",
        avatarUrl: null,
        planType: "free",
        hasFinishedGuide: false,
        region: null,
        registeredAt: "2026-06-09T10:00:00.000Z",
        rawProfile: {
          id: "phone-user-1",
          phone: "13800138000",
          userName: "喜乐松鼠",
          createdAt: "2026-06-09T10:00:00.000Z"
        }
      },
      uuid: "phone-user-1"
    });
    const before = store.db.prepare("SELECT phone FROM cloud_accounts WHERE uuid = ?").get("phone-user-1") as { phone: string | null };
    const session = store.repositories.accountSession.get();
    const after = store.db.prepare("SELECT phone FROM cloud_accounts WHERE uuid = ?").get("phone-user-1") as { phone: string | null };
    store.close();

    expect(before.phone).toBeNull();
    expect(session).toMatchObject({
      authenticated: true,
      profile: {
        phoneNumber: "13800138000"
      }
    });
    expect(after.phone).toBe("13800138000");
  });
});

describe("weknora credential", () => {
  function upsertAccount(
    store: ReturnType<typeof createAppStateStore>,
    userId: string,
    uuid: string,
    cloudUuid: string
  ): void {
    store.repositories.accountSession.upsert({
      profile: {
        userId,
        email: null,
        phoneNumber: null,
        nickname: `user-${userId}`,
        avatarUrl: null,
        planType: null,
        hasFinishedGuide: null,
        region: null,
        registeredAt: null,
        identityProvider: "cuberouter",
        username: `user-${userId}`,
        organizationName: "yeebo",
        rawProfile: { username: `user-${userId}` }
      },
      uuid,
      cloudUuid,
      authChannel: "cuberouter"
    });
  }

  const state = {
    baseUrl: "https://weknora.example.com",
    accessToken: "wk-token",
    accessExpiresAt: 4_102_444_800,
    tenantId: 2,
    tenantName: "yeebo",
    mcpEndpointId: "ep-1",
    mcpToken: "mcp-token"
  };

  it("stores, reads and clears the WeKnora credential", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });
    upsertAccount(store, "7", "cuberouter:7", "jwt-a");

    store.repositories.accountSession.setWeKnoraCredential(state);
    expect(store.repositories.accountSession.getWeKnoraCredential()).toEqual(state);

    store.repositories.accountSession.clearWeKnoraCredential();
    expect(store.repositories.accountSession.getWeKnoraCredential()).toBeNull();
    expect(store.repositories.accountSession.get().authenticated).toBe(true);
    store.close();
  });

  it("keeps WeKnora credentials per account", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });

    upsertAccount(store, "7", "cuberouter:7", "jwt-a");
    store.repositories.accountSession.setWeKnoraCredential(state);

    upsertAccount(store, "8", "cuberouter:8", "jwt-b");
    expect(store.repositories.accountSession.getWeKnoraCredential()).toBeNull();

    expect(store.repositories.accountSession.activateByCloudUuid("jwt-a")).toBe(true);
    expect(store.repositories.accountSession.getWeKnoraCredential()).toEqual(state);
    store.close();
  });

  it("treats a malformed blob as absent", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });
    upsertAccount(store, "7", "cuberouter:7", "jwt-a");

    store.secretStore.set("account:cuberouter:7:weknora-credential", "not-json", {
      uuid: "cuberouter:7",
      purpose: "weknora_credential"
    });

    expect(store.repositories.accountSession.getWeKnoraCredential()).toBeNull();
    store.close();
  });

  it("treats a partial blob as absent", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });
    upsertAccount(store, "7", "cuberouter:7", "jwt-a");

    store.secretStore.set(
      "account:cuberouter:7:weknora-credential",
      JSON.stringify({
        baseUrl: "https://weknora.example.com",
        accessToken: "wk-token",
        accessExpiresAt: 4_102_444_800
      }),
      { uuid: "cuberouter:7", purpose: "weknora_credential" }
    );

    expect(store.repositories.accountSession.getWeKnoraCredential()).toBeNull();
    store.close();
  });

  it("accepts the service-written shape with empty MCP fields", () => {
    tempDir = mkdtempSync(join(tmpdir(), "memmy-account-session-"));
    const store = createAppStateStore({ databasePath: join(tempDir, "app.sqlite") });
    upsertAccount(store, "7", "cuberouter:7", "jwt-a");

    const withoutMcp = { ...state, mcpEndpointId: "", mcpToken: "" };
    store.repositories.accountSession.setWeKnoraCredential(withoutMcp);

    expect(store.repositories.accountSession.getWeKnoraCredential()).toEqual(withoutMcp);
    store.close();
  });
});
