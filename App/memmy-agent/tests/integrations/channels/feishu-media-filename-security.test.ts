import path from "node:path";
import { describe, expect, it } from "vitest";
import { FeishuChannel } from "../../../src/integrations/channels/feishu.js";

describe("Feishu media filename security", () => {
  it("reduces a path to its own basename on every platform", () => {
    expect(FeishuChannel.safeMediaFilename("../escaped.txt", "fallback.bin")).toBe("escaped.txt");
    // The regression this pins: `path.basename` splits on the *running* platform,
    // so this input became `evil_.png` on Windows and `.._evil_.png` on POSIX.
    expect(FeishuChannel.safeMediaFilename("..\\evil?.png", "fallback.bin")).toBe("evil_.png");
    expect(FeishuChannel.safeMediaFilename("a/b\\c.png", "fallback.bin")).toBe("c.png");
    expect(FeishuChannel.safeMediaFilename("/tmp/x.png", "fallback.bin")).toBe("x.png");
  });

  it("falls back when nothing usable is left", () => {
    expect(FeishuChannel.safeMediaFilename("", "fallback.bin")).toBe("fallback.bin");
    expect(FeishuChannel.safeMediaFilename(null, "fallback.bin")).toBe("fallback.bin");
    // Dot-only names must not survive: `path.join(mediaDir, "..")` leaves the dir.
    expect(FeishuChannel.safeMediaFilename("..", "fallback.bin")).toBe("fallback.bin");
    expect(FeishuChannel.safeMediaFilename("../../", "fallback.bin")).toBe("fallback.bin");
  });

  it("always returns a single path segment", () => {
    for (const input of ["..\\..\\etc\\passwd", "/tmp/x.png", "报表?.png", "a b.png"]) {
      const safe = FeishuChannel.safeMediaFilename(input, "fallback.bin");
      expect(path.basename(safe)).toBe(safe);
      expect(safe).not.toMatch(/[\\/]/);
      expect(safe).not.toMatch(/^\.+$/);
      expect(safe.length).toBeGreaterThan(0);
    }
  });
});
