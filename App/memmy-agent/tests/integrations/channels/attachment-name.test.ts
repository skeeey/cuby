import path from "node:path";
import { describe, expect, it } from "vitest";
import { safeAttachmentName } from "../../../src/integrations/channels/attachment-name.js";

describe("safeAttachmentName", () => {
  it("takes the last component for either separator", () => {
    expect(safeAttachmentName("..\\evil?.png", "fallback.bin")).toBe("evil_.png");
    expect(safeAttachmentName("a/b\\c.png", "fallback.bin")).toBe("c.png");
    expect(safeAttachmentName("/tmp/x.png", "fallback.bin")).toBe("x.png");
    expect(safeAttachmentName("C:\\Windows\\x.png", "fallback.bin")).toBe("x.png");
  });

  it("refuses dot-only and empty names", () => {
    for (const name of ["", "   ", null, undefined, ".", "..", "...", "../../"]) {
      expect(safeAttachmentName(name, "fallback.bin")).toBe("fallback.bin");
    }
  });

  it("returns an empty fallback unchanged for callers that default themselves", () => {
    expect(safeAttachmentName("..", "")).toBe("");
    expect(safeAttachmentName(null, "")).toBe("");
  });

  it("replaces reserved characters and collapses the runs", () => {
    expect(safeAttachmentName('a"b<c>.png', "f")).toBe("a_b_c_.png");
    expect(safeAttachmentName("a???b.png", "f")).toBe("a_b.png");
  });

  it("keeps unicode letters only when asked", () => {
    expect(safeAttachmentName("报表.png", "f", { unicode: true })).toBe("报表.png");
    // ASCII-only channels keep their historical shape, but must not lose the dot.
    expect(safeAttachmentName("报表.png", "f")).toBe("_.png");
  });

  it("keeps extra punctuation only when asked", () => {
    expect(safeAttachmentName("图 (1)【终】.png", "f", { unicode: true, extra: "()（）【】" }))
      .toBe("图_(1)【终】.png");
    expect(safeAttachmentName("图 (1).png", "f", { unicode: true })).toBe("图_1_.png");
  });

  it("always returns one segment that cannot climb", () => {
    for (const name of ["..\\..\\etc\\passwd", "../../root/.ssh/id_rsa", "a b.png"]) {
      const safe = safeAttachmentName(name, "fallback.bin");
      expect(path.basename(safe)).toBe(safe);
      expect(safe).not.toMatch(/[\\/]/);
      expect(safe).not.toBe(".");
      expect(safe).not.toBe("..");
    }
  });
});
