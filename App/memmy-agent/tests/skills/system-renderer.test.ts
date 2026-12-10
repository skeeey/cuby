import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const officeSkills = ["docx", "pptx", "xlsx"];

const helperPath = (skill: string) =>
  path.join(root, "src/skills", skill, "scripts/lib/system-renderer.mjs");

async function loadHelper(skill = "docx") {
  return import(pathToFileURL(helperPath(skill)).href) as Promise<{
    searchDirectories: (name: string, options?: Record<string, unknown>) => { install: string[]; path: string[] };
    findExecutable: (name: string, options?: Record<string, unknown>) => string | null;
    resolveSystemRenderer: (names: string[], options?: Record<string, unknown>) => Record<string, string>;
    hasTools: (found: Record<string, string>, names: string[]) => boolean;
    systemRendererNote: (names: string[], found: Record<string, string>) => string;
  }>;
}

function makeTempTools(names: string[]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cuby-system-renderer-"));
  const suffix = process.platform === "win32" ? ".exe" : "";
  for (const name of names) fs.writeFileSync(path.join(directory, `${name}${suffix}`), "");
  return directory;
}

describe("system Office renderer resolution", () => {
  it("keeps one identical helper in every Office skill", () => {
    // The copy is deliberate: a skill directory has to stay self-contained.
    // The test is what stops the three copies from drifting apart.
    const sources = officeSkills.map((skill) => fs.readFileSync(helperPath(skill), "utf8"));
    expect(sources[1]).toBe(sources[0]);
    expect(sources[2]).toBe(sources[0]);
  });

  it("looks where each platform actually installs LibreOffice and Poppler", async () => {
    const { searchDirectories } = await loadHelper();

    const macOffice = searchDirectories("soffice", { platform: "darwin", env: { PATH: "/custom/bin" } });
    expect(macOffice.install).toContain("/Applications/LibreOffice.app/Contents/MacOS");
    expect(macOffice.path).toEqual(["/custom/bin"]);

    const macPoppler = searchDirectories("pdftoppm", { platform: "darwin", env: { PATH: "" } });
    expect(macPoppler.install).toContain("/opt/homebrew/bin");
    expect(macPoppler.install).toContain("/usr/local/bin");

    const windowsOffice = searchDirectories("soffice", {
      platform: "win32",
      env: { PATH: "", ProgramFiles: "C:\\Program Files" },
    });
    expect(windowsOffice.install).toContain(path.join("C:\\Program Files", "LibreOffice", "program"));

    const linuxOffice = searchDirectories("soffice", { platform: "linux", env: { PATH: "/usr/bin" } });
    expect(linuxOffice.install).toContain("/usr/lib/libreoffice/program");
  });

  it("returns absolute paths for tools it finds and nothing for tools it cannot", async () => {
    const { findExecutable, resolveSystemRenderer, hasTools, systemRendererNote } = await loadHelper();
    const directory = makeTempTools(["soffice", "pdftoppm"]);

    const found = resolveSystemRenderer(["soffice", "pdfinfo", "pdftoppm"], { directories: [directory] });
    expect(found.soffice).toBe(path.join(directory, process.platform === "win32" ? "soffice.exe" : "soffice"));
    expect(found.pdftoppm).toBeTruthy();
    expect(found.pdfinfo).toBeUndefined();
    expect(hasTools(found, ["soffice", "pdftoppm"])).toBe(true);
    expect(hasTools(found, ["soffice", "pdfinfo", "pdftoppm"])).toBe(false);

    // A partial installation reports what is missing instead of looking like a
    // machine with no renderer at all.
    const partial = systemRendererNote(["soffice", "pdfinfo", "pdftoppm"], found);
    expect(partial).toContain("incomplete");
    expect(partial).toContain("pdfinfo");
    expect(partial).toContain("CUBY_OFFICE_RENDERING_ROOT");

    expect(findExecutable("pdfinfo", { directories: [directory] })).toBeNull();
  });

  it("reports nothing found without claiming an install is present", async () => {
    const { resolveSystemRenderer, systemRendererNote } = await loadHelper();
    const found = resolveSystemRenderer(["soffice"], { directories: [path.join(os.tmpdir(), "cuby-absent-tools")] });
    expect(found).toEqual({});
    const note = systemRendererNote(["soffice"], found);
    expect(note).toContain("no bundled Office renderer");
    expect(note).toContain("soffice");
  });
});
