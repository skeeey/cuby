import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const buildEnv = {
  ...process.env,
};
const pptxScripts = path.join(root, "src/skills/pptx/scripts");
const xlsxScripts = path.join(root, "src/skills/xlsx/scripts");

function run(script: string, args: string[] = []) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
}

describe("document skill CLIs", () => {
  it("exposes every PPTX and XLSX entry point as a standalone CLI", () => {
    const scripts = [
      ...fs.readdirSync(pptxScripts).filter((name) => name.endsWith(".mjs")).map((name) => path.join(pptxScripts, name)),
      ...fs.readdirSync(path.join(pptxScripts, "office")).filter((name) => name.endsWith(".mjs")).map((name) => path.join(pptxScripts, "office", name)),
      ...fs.readdirSync(xlsxScripts).filter((name) => name.endsWith(".mjs")).map((name) => path.join(xlsxScripts, name)),
      ...fs.readdirSync(path.join(xlsxScripts, "office")).filter((name) => name.endsWith(".mjs")).map((name) => path.join(xlsxScripts, "office", name)),
    ];
    for (const script of scripts) {
      const result = run(script, ["--help"]);
      expect(result.status, script).toBe(0);
    }
  });

  it("rejects missing inputs without touching the filesystem", () => {
    const missingPptx = run(path.join(pptxScripts, "check_deck.mjs"), ["--input", path.join(os.tmpdir(), "missing-memmy-deck.pptx"), "--json"]);
    expect(missingPptx.status).not.toBe(0);
    expect(missingPptx.stdout).toContain('"ok":false');
    const missingXlsx = run(path.join(xlsxScripts, "inspect_workbook.mjs"), ["--input", path.join(os.tmpdir(), "missing-memmy-workbook.xlsx"), "--json"]);
    expect(missingXlsx.status).not.toBe(0);
    expect(missingXlsx.stdout).toContain('"ok":false');
  });

  it("distributes the Office skills with their entry points", () => {
    const skills = ["docx", "pptx", "xlsx"];
    const sources = skills.map((skill) => fs.readFileSync(path.join(root, "src/skills", skill, "SKILL.md"), "utf8"));
    // Windows cannot execFileSync a .cmd shim, so route npm through cmd.exe.
    execFileSync(
      process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "npm",
      process.platform === "win32"
        ? ["/d", "/s", "/c", "npm.cmd run --ignore-scripts build"]
        : ["run", "--ignore-scripts", "build"],
      { cwd: root, env: buildEnv, stdio: "pipe" },
    );
    for (const [index, skill] of skills.entries()) {
      expect(fs.existsSync(path.join(root, "dist/skills", skill, "SKILL.md"))).toBe(true);
      expect(fs.existsSync(path.join(root, "dist/skills", skill, "scripts"))).toBe(true);
      // The build copies, it never rewrites the source.
      expect(fs.readFileSync(path.join(root, "src/skills", skill, "SKILL.md"), "utf8")).toBe(sources[index]);
    }
    // The renderer payload is still absent: nothing in this repository
    // provisions LibreOffice or Poppler.
    expect(fs.existsSync(path.join(root, "dist/extra-dependencies/office-rendering"))).toBe(false);
  }, 60_000);
});
