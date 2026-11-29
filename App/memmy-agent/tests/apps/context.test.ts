import { describe, expect, it } from "vitest";
import {
  appContextRuntimeLines,
  MAX_APP_VIEW_CONTEXT_CHARS,
  normalizeWebuiAppContext,
} from "../../src/apps/context.js";

describe("app context runtime lines", () => {
  it("describes the active app and its tool prefix", () => {
    const lines = appContextRuntimeLines({
      webui_app_context: { appId: "example-notes", name: "Example Notes" },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Example Notes");
    expect(lines[0]).toContain("example-notes");
    expect(lines[0]).toContain("mcp_example-notes_");
  });

  it("ignores missing or malformed context", () => {
    expect(appContextRuntimeLines(null)).toEqual([]);
    expect(appContextRuntimeLines({})).toEqual([]);
    expect(appContextRuntimeLines({ webui_app_context: { appId: "" } })).toEqual([]);
  });

  it("names the view the user is looking at", () => {
    const lines = appContextRuntimeLines({
      webui_app_context: { appId: "example-notes", name: "Example Notes", viewId: "v-42" },
    });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("v-42");
    expect(lines[1]).toContain("not from earlier messages");
    // No snapshot means the model must not pretend to see the screen.
    expect(lines.join("\n")).not.toContain("View state");
  });

  it("passes the app-reported snapshot through as JSON", () => {
    const lines = appContextRuntimeLines({
      webui_app_context: {
        appId: "example-notes",
        viewId: "v-42",
        view: { selectedNoteId: "3", filter: "all" },
      },
    });
    const stateLine = lines.find((line) => line.startsWith("App view state"));
    expect(stateLine).toBeDefined();
    expect(stateLine).toContain('{"selectedNoteId":"3","filter":"all"}');
  });
});

describe("normalizeWebuiAppContext", () => {
  it("keeps the view snapshot", () => {
    expect(normalizeWebuiAppContext({
      appId: " notes ",
      name: " Notes ",
      viewId: " v1 ",
      view: { selected: 1 },
    })).toEqual({
      appId: "notes",
      name: "Notes",
      viewId: "v1",
      view: { selected: 1 },
    });
  });

  it("drops a snapshot that is not a plain object", () => {
    expect(normalizeWebuiAppContext({ appId: "notes", view: ["a"] })).toEqual({ appId: "notes" });
    expect(normalizeWebuiAppContext({ appId: "notes", view: "text" })).toEqual({ appId: "notes" });
  });

  it("compacts a snapshot past the prompt budget instead of dropping it", () => {
    const context = normalizeWebuiAppContext({
      appId: "notes",
      viewId: "v1",
      view: {
        noteCount: 40,
        notes: Array.from({ length: 40 }, (_, i) => ({ id: String(i), text: "x".repeat(80) })),
      },
    });
    expect(context?.appId).toBe("notes");
    expect(context?.viewId).toBe("v1");
    expect(context?.viewTruncated).toBe(true);
    expect(context?.view?.noteCount).toBe(40);
    const notes = context?.view?.notes as Array<{ id: string; text: string }>;
    expect(notes.length).toBeLessThan(40);
    expect(JSON.stringify(context?.view).length).toBeLessThanOrEqual(MAX_APP_VIEW_CONTEXT_CHARS);
  });

  it("still drops a snapshot whose bulk is one oversized string", () => {
    const context = normalizeWebuiAppContext({
      appId: "notes",
      viewId: "v1",
      view: { document: "x".repeat(MAX_APP_VIEW_CONTEXT_CHARS + 10) },
    });
    // Clipping a single document would hand the model a sentence fragment; the
    // app should have sent a summary instead.
    expect(context).toEqual({ appId: "notes", viewId: "v1" });
  });

  it("keeps a snapshot that fits untouched", () => {
    const view = { noteCount: 2, notes: [{ id: "1", text: "milk" }] };
    const context = normalizeWebuiAppContext({ appId: "notes", view });
    expect(context?.view).toEqual(view);
    expect(context?.viewTruncated).toBeUndefined();
  });

  it("says so in the runtime lines when a snapshot was compacted", () => {
    const lines = appContextRuntimeLines({
      webui_app_context: {
        appId: "notes",
        viewId: "v1",
        view: { notes: Array.from({ length: 40 }, (_, i) => ({ id: String(i), text: "x".repeat(80) })) },
      },
    });
    expect(lines.join("\n")).toContain("shortened to fit the prompt budget");
  });

  it("strips non-JSON values instead of failing the whole context", () => {
    const context = normalizeWebuiAppContext({
      appId: "notes",
      view: { kept: "yes", dropped: undefined, fn: () => 1 },
    });
    expect(context?.view).toEqual({ kept: "yes" });
  });

  it("requires an app id", () => {
    expect(normalizeWebuiAppContext(null)).toBeNull();
    expect(normalizeWebuiAppContext({ viewId: "v1" })).toBeNull();
  });
});
