import { describe, expect, it, vi } from "vitest";
import { handleAppHostRuntimeControl } from "../../src/apps/host-control.js";
import { InboundMessage } from "../../src/core/runtime-messages/events.js";

it("lists app summaries through an ack", async () => {
  const ack = vi.fn();
  const apps = { summaries: vi.fn(() => [{ id: "demo" }]), openEntryPoint: vi.fn() } as any;
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "apps",
    metadata: { runtimeControl: "apps", action: "list", ack },
  });
  expect(await handleAppHostRuntimeControl({ apps, msg })).toBe(true);
  expect(ack).toHaveBeenCalledWith({ ok: true, result: { apps: [{ id: "demo" }] } });
});

it("opens an entry point through an ack", async () => {
  const ack = vi.fn();
  const view = { viewId: "v1" };
  const openEntryPoint = vi.fn(async () => view);
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "apps",
    metadata: {
      runtimeControl: "apps", action: "open", ack,
      appId: "demo", sessionKey: "websocket:app-1", workspace: "/tmp/ws",
    },
  });
  await handleAppHostRuntimeControl({ apps: { summaries: vi.fn(), openEntryPoint } as any, msg });
  expect(openEntryPoint).toHaveBeenCalledWith("demo", { sessionKey: "websocket:app-1", workspace: "/tmp/ws" });
  expect(ack).toHaveBeenCalledWith({ ok: true, result: { view } });
});

it("fails closed for unknown actions and missing apps", async () => {
  const ack = vi.fn();
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "apps",
    metadata: { runtimeControl: "apps", action: "nope", ack },
  });
  await handleAppHostRuntimeControl({ apps: null, msg });
  expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
});

it("applies an identity pushed by the desktop", async () => {
  const ack = vi.fn();
  const identity = { signedIn: true, username: "ann", organizationName: "yeebo" };
  const applyIdentity = vi.fn(async () => undefined);
  const getIdentity = vi.fn(() => identity);
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "apps",
    metadata: { runtimeControl: "apps", action: "identity", identity, ack },
  });
  await handleAppHostRuntimeControl({ apps: { applyIdentity, getIdentity } as any, msg });
  expect(applyIdentity).toHaveBeenCalledWith(identity);
  expect(ack).toHaveBeenCalledWith({ ok: true, result: { identity } });
});

it("reloads the registry after an install and answers with the new list", async () => {
  const ack = vi.fn();
  const reload = vi.fn(async () => undefined);
  const summaries = vi.fn(() => [{ id: "uploaded" }]);
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "apps",
    metadata: { runtimeControl: "apps", action: "reload", ack },
  });

  await handleAppHostRuntimeControl({ apps: { reload, summaries } as any, msg });

  expect(reload).toHaveBeenCalledTimes(1);
  expect(ack).toHaveBeenCalledWith({ ok: true, result: { apps: [{ id: "uploaded" }] } });
});

it("reports a reload failure instead of a stale app list", async () => {
  const ack = vi.fn();
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "apps",
    metadata: { runtimeControl: "apps", action: "reload", ack },
  });

  await handleAppHostRuntimeControl({
    apps: { reload: vi.fn(async () => { throw new Error("boom"); }), summaries: vi.fn() } as any,
    msg,
  });

  expect(ack).toHaveBeenCalledWith({ ok: false, error: "boom" });
});

it("ignores other runtime controls", async () => {
  const ack = vi.fn();
  const msg = new InboundMessage({
    channel: "system", chatId: "runtime", content: "appBridge",
    metadata: { runtimeControl: "appBridge", ack },
  });
  expect(await handleAppHostRuntimeControl({ apps: null, msg })).toBe(false);
  expect(ack).not.toHaveBeenCalled();
});
