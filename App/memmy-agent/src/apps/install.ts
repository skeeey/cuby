import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { parseAppManifest, type AppManifest } from "@memmy/local-api-contracts";
import type { AppRegistryEntry } from "./registry.js";
import type { AppRoots } from "./roots.js";
import { AppRuntimeError, assertRuntimeUsable, resolveServerCommand } from "./runtime-probe.js";
import { assertSetupUsable, AppSetupError, runSetupHook } from "./setup.js";

/**
 * Files above these limits are refused before anything is written to disk.
 *
 * Sized for the worst realistic case: a bundled Python with pandas/scipy/numpy
 * unpacks to roughly 600 MB across 10k–15k files, so the old 256 MB / 4000
 * ceiling rejected packages that are perfectly valid.
 */
export const MAX_APP_PACKAGE_BYTES = 1024 * 1024 * 1024;
export const MAX_APP_PACKAGE_FILES = 20_000;

const JUNK_SEGMENTS = new Set(["__MACOSX"]);
const JUNK_FILES = new Set([".DS_Store", "Thumbs.db"]);

export class AppInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppInstallError";
  }
}

type UserRegistryApp = {
  id: string;
  version: string;
  path: string;
  hash?: string;
};

/** The slice of a JSZip entry this installer reads, typed locally so the
 *  package's `export =` namespace does not leak into our signatures. */
type ZipEntry = {
  name: string;
  dir: boolean;
  unixPermissions?: number | string | null;
  async(type: "nodebuffer"): Promise<Buffer>;
};

type PackageFile = {
  /** Path inside the package, already stripped of the package root folder. */
  relativePath: string;
  entry: ZipEntry;
  /** Symlink entries carry their target as file content; written last. */
  symlink: boolean;
};

export type InstalledApp = {
  entry: AppRegistryEntry;
  replaced: boolean;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Rejects archive names that could land outside the app folder. JSZip also
 *  normalises these away on load, but the check stays as the last line. */
export function assertSafeZipName(name: string): void {
  if (name.includes("\\")) {
    throw new AppInstallError(`应用包内存在非法路径: ${name}`);
  }
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
    throw new AppInstallError(`应用包内存在绝对路径: ${name}`);
  }
  const segments = name.split("/");
  if (segments.some((segment) => segment === ".." || segment === "" || segment === ".")) {
    throw new AppInstallError(`应用包内存在非法路径: ${name}`);
  }
}

function isJunkPath(name: string): boolean {
  const segments = name.split("/");
  if (segments.some((segment) => JUNK_SEGMENTS.has(segment))) return true;
  return JUNK_FILES.has(segments[segments.length - 1]!);
}

function isSymlink(entry: ZipEntry): boolean {
  const permissions = entry.unixPermissions;
  if (permissions == null) return false;
  const mode = typeof permissions === "string" ? Number.parseInt(permissions, 8) : permissions;
  if (!Number.isFinite(mode)) return false;
  return (mode & 0o170000) === 0o120000;
}

/**
 * Finds the folder that holds `app.json`.
 *
 * Packages are accepted with the manifest at the archive root or inside a single
 * top-level folder — the shape `zip -r app.zip my-app/` and most OS "compress
 * folder" actions produce.
 */
function detectPackageRoot(names: string[]): string {
  if (names.includes("app.json")) return "";
  const roots = new Set(names.map((name) => name.split("/")[0]!));
  const candidate = roots.size === 1 ? [...roots][0]! : null;
  if (candidate && names.includes(`${candidate}/app.json`)) return `${candidate}/`;
  throw new AppInstallError("应用包根目录缺少 app.json");
}

async function readPackageFiles(zip: Buffer): Promise<PackageFile[]> {
  let archive: JSZip;
  try {
    archive = await JSZip.loadAsync(zip, { checkCRC32: false });
  } catch (error) {
    throw new AppInstallError(`不是有效的 zip 包: ${errorMessage(error)}`);
  }

  const entries = Object.values(archive.files) as ZipEntry[];
  const files = entries.filter((entry) => !entry.dir && !isJunkPath(entry.name));
  if (!files.length) throw new AppInstallError("应用包是空的");
  if (files.length > MAX_APP_PACKAGE_FILES) {
    throw new AppInstallError(
      `应用包文件过多（${files.length} > ${MAX_APP_PACKAGE_FILES} 个），请精简依赖或改用运行时安装`,
    );
  }
  for (const file of files) assertSafeZipName(file.name);

  const root = detectPackageRoot(files.map((file) => file.name));
  return files.map((entry) => ({
    relativePath: root ? entry.name.slice(root.length) : entry.name,
    entry,
    symlink: isSymlink(entry),
  }));
}

function commandForPlatform(command: unknown): unknown {
  if (typeof command === "string" && command.trim()) return command;
  if (!command || typeof command !== "object" || Array.isArray(command)) return null;
  return (command as Record<string, unknown>)[`${process.platform}-${process.arch}`] ?? null;
}

async function hashTree(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const entries: { path: string; symlink: boolean }[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const item of await readdir(current, { withFileTypes: true })) {
      const fullPath = path.join(current, item.name);
      // `isDirectory()` is false for a link to a directory, so links are
      // recorded by their own text instead of being walked through.
      if (item.isSymbolicLink()) entries.push({ path: fullPath, symlink: true });
      else if (item.isDirectory()) await walk(fullPath);
      else if (item.isFile()) entries.push({ path: fullPath, symlink: false });
    }
  };
  await walk(dir);
  entries.sort((left, right) => left.path.localeCompare(right.path));
  for (const entry of entries) {
    hash.update(path.relative(dir, entry.path).split(path.sep).join("/"));
    hash.update("\0");
    if (entry.symlink) {
      hash.update("link\0");
      hash.update(await readlink(entry.path));
    } else {
      hash.update(await readFile(entry.path));
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function readUserRegistry(userDir: string): Promise<UserRegistryApp[]> {
  const registryPath = path.join(userDir, "registry.json");
  if (!existsSync(registryPath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(registryPath, "utf8"));
  } catch (error) {
    throw new AppInstallError(`应用注册表无法解析，已停止写入: ${errorMessage(error)}`);
  }
  const apps = (parsed as { apps?: unknown } | null)?.apps;
  if (!Array.isArray(apps)) {
    throw new AppInstallError("应用注册表缺少 apps 数组，已停止写入");
  }
  return apps.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.version !== "string" || typeof record.path !== "string") {
      return [];
    }
    return [{
      id: record.id,
      version: record.version,
      path: record.path,
      ...(typeof record.hash === "string" ? { hash: record.hash } : {}),
    }];
  });
}

async function writeUserRegistry(userDir: string, apps: UserRegistryApp[]): Promise<void> {
  const sorted = [...apps].sort((left, right) => left.id.localeCompare(right.id));
  const registryPath = path.join(userDir, "registry.json");
  const stagingPath = `${registryPath}.tmp-${process.pid}`;
  const payload = {
    schemaVersion: 1,
    hostApiVersion: 1,
    generatedAt: new Date().toISOString(),
    apps: sorted,
  };
  await writeFile(stagingPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await rename(stagingPath, registryPath);
}

function entryMode(entry: ZipEntry): number | null {
  const permissions = entry.unixPermissions;
  if (permissions == null) return null;
  const mode = typeof permissions === "string" ? Number.parseInt(permissions, 8) : permissions;
  if (!Number.isFinite(mode)) return null;
  const bits = (mode as number) & 0o777;
  return bits === 0 ? null : bits;
}

function insideOrEqual(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Rejects a symlink that could reach outside the app folder.
 *
 * Absolute targets are refused outright: an app is installed at a path it cannot
 * know when packing, so an absolute link is either broken or a deliberate escape
 * (the classic `lib -> /etc` followed by `lib/shadow`). Relative targets are
 * resolved the way the filesystem will resolve them.
 */
function linkTarget(linkPath: string, raw: string, root: string): { target: string; absolute: string } {
  if (!raw) throw new AppInstallError(`符号链接缺少目标: ${path.basename(linkPath)}`);
  const target = raw.replace(/\0/g, "");
  if (path.isAbsolute(target) || /^[a-zA-Z]:[\\/]/.test(target) || target.startsWith("\\\\")) {
    throw new AppInstallError(
      `符号链接必须指向包内相对路径，已拒绝绝对路径: ${path.basename(linkPath)} -> ${target}`,
    );
  }
  const absolute = path.resolve(path.dirname(linkPath), target);
  if (!insideOrEqual(root, absolute)) {
    throw new AppInstallError(
      `符号链接指向包外路径，已拒绝: ${path.basename(linkPath)} -> ${target}`,
    );
  }
  return { target, absolute };
}

/**
 * Windows only lets privileged processes create real symlinks, and a junction
 * needs no privilege — but a junction is *directory-only* and stores an absolute
 * path. Both limits matter here: a file link that silently became a junction
 * reads back as a directory, and an absolute target breaks the moment the app is
 * renamed into place. So the fallback is used solely for directory targets, and
 * links are only created after the app sits at its final path.
 */
async function createSymlink(target: string, absolute: string, linkPath: string): Promise<void> {
  if (process.platform !== "win32") {
    await symlink(target, linkPath);
    return;
  }
  const targetIsDirectory = await stat(absolute).then(
    (value) => value.isDirectory(),
    () => false,
  );
  try {
    await symlink(target, linkPath, targetIsDirectory ? "dir" : "file");
    return;
  } catch (error) {
    if (!targetIsDirectory) {
      throw new AppInstallError(
        `无法创建符号链接 ${path.basename(linkPath)}：Windows 需要开发者模式或管理员权限才能创建文件符号链接（${errorMessage(error)}）`,
      );
    }
    try {
      await symlink(absolute, linkPath, "junction");
    } catch {
      throw new AppInstallError(
        `无法创建符号链接 ${path.basename(linkPath)}：Windows 需要开发者模式或管理员权限（${errorMessage(error)}）`,
      );
    }
  }
}

/** A link read out of the archive, before it is turned into a real entry. */
type PendingLink = {
  /** Path inside the package, already stripped of the package root folder. */
  relativePath: string;
  /** The link text, exactly as stored in the archive. */
  raw: string;
};

async function readPendingLinks(files: PackageFile[]): Promise<PendingLink[]> {
  const pending: PendingLink[] = [];
  for (const file of files) {
    pending.push({
      relativePath: file.relativePath,
      raw: (await file.entry.async("nodebuffer")).toString("utf8"),
    });
  }
  return pending;
}

/**
 * Rejects escaping link targets before anything is swapped into place.
 *
 * This is deliberately pure path arithmetic: the app is not where it will live
 * yet, and renaming it later is exactly why the links cannot be created here.
 */
function validateLinkTargets(links: PendingLink[], candidateRoot: string): void {
  const root = path.resolve(candidateRoot);
  for (const link of links) {
    linkTarget(path.resolve(root, link.relativePath), link.raw, root);
  }
}

/**
 * Creates the archive's symlinks once the app sits at its final path.
 *
 * Order matters twice over: a link cannot be created before its target exists,
 * and writing a regular file *through* a link would let `lib -> /etc` plus
 * `lib/passwd` escape the app folder. Links are therefore last, each parent is
 * re-checked with `realpath`, and every created link is resolved once more at
 * the end to catch chains like `a -> b`, `b -> /etc`.
 *
 * Doing this after the swap is what makes Windows work: the junction fallback
 * stores an absolute path, so a link created in the staging folder would dangle
 * as soon as the folder was renamed.
 */
async function materializeLinks(links: PendingLink[], appRoot: string): Promise<void> {
  if (!links.length) return;
  // macOS resolves `/var` to `/private/var`, so the lexical root and the real
  // root differ; targets are checked against the former, parents against the
  // latter.
  const rootLexical = path.resolve(appRoot);
  const rootReal = await realpath(appRoot);
  const created: string[] = [];

  for (const link of links) {
    const linkPath = path.resolve(appRoot, link.relativePath);
    const { target, absolute } = linkTarget(linkPath, link.raw, rootLexical);

    await mkdir(path.dirname(linkPath), { recursive: true });
    const parentReal = await realpath(path.dirname(linkPath));
    if (!insideOrEqual(rootReal, parentReal)) {
      throw new AppInstallError(
        `符号链接的上级目录指向包外，已拒绝: ${link.relativePath}`,
      );
    }

    try {
      await createSymlink(target, absolute, linkPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new AppInstallError(
          `应用包内路径重复：${link.relativePath} 同时是文件/目录和符号链接`,
        );
      }
      throw error;
    }
    created.push(linkPath);
  }

  for (const linkPath of created) {
    try {
      const resolved = await realpath(linkPath);
      if (!insideOrEqual(rootReal, resolved)) {
        throw new AppInstallError(
          `符号链接链指向包外路径，已拒绝: ${path.relative(appRoot, linkPath)}`,
        );
      }
    } catch (error) {
      // A dangling link is harmless (it is inside the package and points at a
      // path that also has to be inside), so only real failures matter.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

async function extractFiles(files: PackageFile[], stagingDir: string): Promise<void> {
  const stagingRoot = path.resolve(stagingDir);
  let total = 0;
  for (const file of files) {
    if (file.symlink) continue;
    const destination = path.resolve(stagingDir, file.relativePath);
    if (!destination.startsWith(`${stagingRoot}${path.sep}`)) {
      throw new AppInstallError(`应用包内存在非法路径: ${file.entry.name}`);
    }
    const bytes = await file.entry.async("nodebuffer");
    total += bytes.length;
    if (total > MAX_APP_PACKAGE_BYTES) {
      throw new AppInstallError(
        `应用包解压后体积超过上限（${Math.round(MAX_APP_PACKAGE_BYTES / 1024 / 1024)} MB）`,
      );
    }
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
    // Bundled interpreters and frozen binaries only run if the archive's mode
    // survives the write. `writeFile` always uses 0o666 & ~umask, so a shipped
    // `bin/python3` would land as 0644 and fail with EACCES on macOS/Linux.
    const mode = entryMode(file.entry);
    if (mode !== null && process.platform !== "win32") {
      await chmod(destination, mode);
    }
  }
}

/**
 * The only manifest check that can run before the swap.
 *
 * Existence checks are deferred: a package may legitimately ship its UI entry or
 * its interpreter as a symlink, and links do not exist until the app is in place.
 */
function assertPlatformSupported(manifest: AppManifest): void {
  if (!commandForPlatform(manifest.server.command)) {
    throw new AppInstallError(`该应用不支持当前平台 (${process.platform}-${process.arch})`);
  }
}

function validateManifest(manifest: AppManifest, appRoot: string): void {
  for (const resource of manifest.ui?.resources ?? []) {
    if (!existsSync(path.join(appRoot, resource.entry))) {
      throw new AppInstallError(`应用缺少 UI 入口文件: ${resource.entry}`);
    }
  }
}

/**
 * Rejects a package whose interpreter is not there yet.
 *
 * Finding this at install time is the difference between a clear 400 and a red
 * dot in the sidebar whose tooltip says `MCP error -32000: Connection closed`.
 * A bundled runtime is verified on disk; a system one is resolved against PATH.
 */
async function validateRuntime(manifest: AppManifest, appRoot: string): Promise<void> {
  try {
    const resolved = resolveServerCommand({ manifest, appRoot });
    // Version included: a package that ships Python 3.9 while declaring 3.12 must
    // be refused now, not at start-up where it surfaces as a protocol timeout.
    await assertRuntimeUsable({ manifest, resolved, appRoot, checkVersion: true });
    if (manifest.setup) assertSetupUsable({ manifest, appRoot });
  } catch (error) {
    if (error instanceof AppRuntimeError) throw new AppInstallError(error.message);
    throw error;
  }
}

/**
 * Undoes a swap whose setup hook failed.
 *
 * The new directory is removed and the previous version is put back, so an
 * upgrade that cannot bootstrap leaves a *working* older install instead of a
 * half-initialised one. On Windows a script that left a handle open can block
 * the delete; parking the directory aside still keeps the old version usable.
 */
async function restoreAfterFailedSetup(targetDir: string, backupDir: string | null): Promise<void> {
  await rm(targetDir, { recursive: true, force: true }).catch(async () => {
    await rename(targetDir, `${targetDir}.failed-${Date.now()}`).catch(() => undefined);
  });
  if (backupDir && existsSync(backupDir) && !existsSync(targetDir)) {
    await rename(backupDir, targetDir).catch(() => undefined);
  }
}

/**
 * Keeps the last failed bootstrap next to the registry.
 *
 * The error message already carries the tail, but a 300-second `pip install`
 * produces far more than a dialog can show, and the one line that explains the
 * failure is usually not the last one.
 */
async function writeSetupLog(
  userDir: string,
  manifest: AppManifest,
  error: AppSetupError,
): Promise<string | null> {
  const dir = path.join(userDir, ".setup-logs");
  const logPath = path.join(dir, `${manifest.id}.log`);
  const body = [
    `# ${manifest.id}@${manifest.version} setup failed at ${new Date().toISOString()}`,
    `# ${error.message.split("\n")[0]}`,
    "",
    error.output || "(no output)",
    "",
  ].join("\n");
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(logPath, body, "utf8");
    return logPath;
  } catch {
    return null;
  }
}

/**
 * Installs an app package into the user app directory and rewrites
 * `registry.json`.
 *
 * The package is unpacked into a sibling staging directory and swapped in with
 * renames, so a bad archive can never leave a half-written app behind. Once the
 * swap succeeds the manifest's `setup` hook runs inside the final directory; if
 * it fails the previous version is restored and the package is rejected. The
 * caller is responsible for reloading the app host afterwards.
 */
export async function installAppPackage(input: {
  roots: AppRoots;
  zip: Buffer;
  fileName?: string;
  /** Overrides `setup.timeout`; tests use it to avoid waiting out a kill. */
  setupTimeoutMs?: number;
  log?: (line: string) => void;
}): Promise<InstalledApp> {
  if (!input.zip.length) throw new AppInstallError("应用包内容为空");
  if (input.zip.length > MAX_APP_PACKAGE_BYTES) throw new AppInstallError("应用包体积超过上限");
  if (input.fileName && !input.fileName.toLowerCase().endsWith(".zip")) {
    throw new AppInstallError("应用包必须是 .zip 文件");
  }

  const userDir = path.resolve(input.roots.user);
  await mkdir(userDir, { recursive: true });

  const files = await readPackageFiles(input.zip);
  // Link text is read up front so an escaping package is rejected before any
  // staging folder exists, but the links themselves are only created once the
  // app is at its final path (see `materializeLinks`).
  const pendingLinks = await readPendingLinks(files.filter((file) => file.symlink));
  const stagingDir = await mkdtemp(path.join(userDir, ".install-"));
  try {
    await extractFiles(files, stagingDir);
    validateLinkTargets(pendingLinks, stagingDir);

    const manifestPath = path.join(stagingDir, "app.json");
    if (!existsSync(manifestPath)) throw new AppInstallError("应用包根目录缺少 app.json");
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
      throw new AppInstallError(`app.json 不是有效的 JSON: ${errorMessage(error)}`);
    }
    const manifest = parseAppManifest(raw);
    // The only check that can run before the swap: everything else may be a
    // symlink, which does not exist until the app is at its final path.
    assertPlatformSupported(manifest);

    const targetDir = path.join(userDir, manifest.id);

    // Swap in first, bootstrap second: a venv writes its own absolute path into
    // `pyvenv.cfg` and shebangs, and `pip --target` records the prefix. Setting
    // up a staging folder that is then renamed yields an app that only breaks
    // later, on start. The cost is that a failed setup must be undone by hand.
    let backupDir: string | null = null;
    if (existsSync(targetDir)) {
      backupDir = `${targetDir}.old-${Date.now()}`;
      await rename(targetDir, backupDir);
    }
    try {
      await rename(stagingDir, targetDir);
    } catch (error) {
      if (backupDir) await rename(backupDir, targetDir).catch(() => undefined);
      throw error;
    }

    try {
      await materializeLinks(pendingLinks, targetDir);
      validateManifest(manifest, targetDir);
      await validateRuntime(manifest, targetDir);
      if (manifest.setup) {
        await runSetupHook({
          manifest,
          appRoot: targetDir,
          env: process.env,
          timeoutMs: input.setupTimeoutMs,
          log: input.log,
        });
      }
    } catch (error) {
      await restoreAfterFailedSetup(targetDir, backupDir);
      if (error instanceof AppSetupError) {
        const logPath = await writeSetupLog(userDir, manifest, error);
        throw new AppInstallError(
          logPath ? `${error.message}\n\n完整日志：${logPath}` : error.message,
        );
      }
      if (error instanceof AppRuntimeError) throw new AppInstallError(error.message);
      throw error;
    }

    // Hashed after setup so the recorded digest describes what actually landed,
    // dependencies included, rather than the bare archive contents.
    const hash = await hashTree(targetDir);

    const registry = await readUserRegistry(userDir);
    const next = registry.filter((app) => app.id !== manifest.id);
    next.push({ id: manifest.id, version: manifest.version, path: manifest.id, hash });
    await writeUserRegistry(userDir, next);

    if (backupDir) await rm(backupDir, { recursive: true, force: true }).catch(() => undefined);

    return {
      replaced: backupDir !== null,
      entry: {
        id: manifest.id,
        version: manifest.version,
        path: targetDir,
        source: "user",
        manifest,
        hash,
      },
    };
  } finally {
    // After a successful swap `stagingDir` no longer exists, so this is a no-op.
    if (existsSync(stagingDir)) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
