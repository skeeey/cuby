// Resolves a LibreOffice + Poppler installation that already exists on the
// user's machine. A bundled payload stays the first choice: callers only reach
// this module after every bundled root has been rejected. Every path returned
// here is reported in the caller's output, so a system renderer is never used
// silently — the model and the user can see which engine produced the pages.
//
// This file is duplicated per Office skill instead of shared across them:
// each skill directory has to stay self-contained so it can be packaged and
// read on its own. Keep the three copies byte-identical.
import { statSync } from "node:fs";
import path from "node:path";

const binaryName = (name, platform) => (platform === "win32" ? `${name}.exe` : name);

// Standard installation directories. A desktop LibreOffice does not put
// `soffice` on PATH on macOS or Windows, so PATH alone would never find the
// copy most users actually have.
function installDirectories(name, platform, env) {
  const directories = [];
  if (name === "soffice") {
    if (platform === "darwin") {
      directories.push("/Applications/LibreOffice.app/Contents/MacOS");
      const home = env.HOME || env.USERPROFILE;
      if (home) directories.push(path.join(home, "Applications/LibreOffice.app/Contents/MacOS"));
    } else if (platform === "win32") {
      for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
        if (root) directories.push(path.join(root, "LibreOffice", "program"));
      }
      if (env.LOCALAPPDATA) directories.push(path.join(env.LOCALAPPDATA, "Programs", "LibreOffice", "program"));
    } else {
      directories.push(
        "/usr/lib/libreoffice/program",
        "/usr/lib64/libreoffice/program",
        "/opt/libreoffice/program",
        "/snap/libreoffice/current/lib/libreoffice/program",
      );
    }
    return directories;
  }
  if (platform === "darwin") {
    directories.push("/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin");
  } else if (platform === "win32") {
    for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
      if (!root) continue;
      directories.push(path.join(root, "poppler", "Library", "bin"), path.join(root, "poppler", "bin"));
    }
  } else {
    directories.push("/usr/bin", "/usr/local/bin", "/snap/bin");
  }
  return directories;
}

export function searchDirectories(name, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fromPath = String(env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter(Boolean);
  return { install: installDirectories(name, platform, env), path: fromPath };
}

export function findExecutable(name, options = {}) {
  const platform = options.platform ?? process.platform;
  const file = binaryName(name, platform);
  const directories = options.directories ?? [
    ...(options.installDirectories ?? searchDirectories(name, options).install),
    ...(options.pathDirectories ?? searchDirectories(name, options).path),
  ];
  for (const directory of directories) {
    const candidate = path.join(directory, file);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not in this directory; keep looking.
    }
  }
  return null;
}

// Returns `{ soffice?: path, pdfinfo?: path, pdftoppm?: path }` for the tools
// that were found. Callers decide which subset they need: DOCX/PPTX need all
// three, XLSX conversion needs `soffice`, page rasterization needs `pdftoppm`.
export function resolveSystemRenderer(names, options = {}) {
  const found = {};
  for (const name of names) {
    const file = findExecutable(name, options);
    if (file) found[name] = file;
  }
  return found;
}

export function hasTools(found, names) {
  return names.every((name) => Boolean(found[name]));
}

// One line naming what was found, or what is missing and how to fix it. The
// wording never suggests installing on the user's behalf.
export function systemRendererNote(names, found) {
  const present = names.filter((name) => found[name]).map((name) => `${name} (${found[name]})`);
  const missing = names.filter((name) => !found[name]);
  if (missing.length === 0) return `system renderer: ${present.join(", ")}`;
  const remedy = `install it, or point CUBY_OFFICE_RENDERING_ROOT at a bundle that provides ${names.join(", ")}`;
  if (present.length === 0) {
    return `no bundled Office renderer and no system LibreOffice/Poppler installation on this machine (missing ${missing.join(", ")}); ${remedy}`;
  }
  return `system installation is incomplete: found ${present.join(", ")}, missing ${missing.join(", ")}; ${remedy}`;
}
