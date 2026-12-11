import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import path from "node:path";
import semver from "semver";
import type { AppManifest } from "@memmy/local-api-contracts";

/**
 * Where the interpreter behind `server.command` comes from.
 *
 * The distinction is declared, never guessed from the command shape alone beyond
 * one rule: a command that contains a path separator can only mean a file inside
 * the package. Everything else is a system command.
 */
export type AppRuntimeSource = "bundled" | "system";

export type AppRuntimeErrorCode =
  | "runtime_unsupported_platform"
  | "runtime_invalid_command"
  | "runtime_missing"
  | "runtime_not_executable"
  | "runtime_not_allowed"
  | "runtime_version";

/**
 * A start failure the user can act on.
 *
 * Raw spawn failures are `MCP error -32000: Connection closed`, which says
 * nothing about which file was missing or which version was wrong. Everything
 * the host can determine up front is raised as this error instead.
 */
export class AppRuntimeError extends Error {
  readonly code: AppRuntimeErrorCode;

  constructor(code: AppRuntimeErrorCode, message: string) {
    super(message);
    this.name = "AppRuntimeError";
    this.code = code;
  }
}

export type ResolvedServerCommand = {
  /** Absolute path for files inside the package, bare name for system commands. */
  command: string;
  source: AppRuntimeSource;
  platformKey: string;
};

const RUNTIME_LABELS: Record<string, string> = {
  python: "Python",
  node: "Node.js",
  binary: "可执行文件",
};

function runtimeLabel(manifest: AppManifest): string {
  const kind = manifest.runtime?.kind;
  return (kind && RUNTIME_LABELS[kind]) || "运行时";
}

export function currentPlatformKey(): string {
  return `${process.platform}-${process.arch}`;
}

function looksLikePath(command: string): boolean {
  return command.includes("/") || command.includes("\\");
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Pulls the command for this platform out of a manifest field.
 *
 * Relative commands are always resolved under `appRoot`: the manifest spec says
 * relative paths are relative to `${APP_ROOT}`, and a package that names a file
 * it does not carry is a packaging bug, not a reason to search `PATH`.
 *
 * Shared by `server.command` and `setup.command`: both may name a file in the
 * package (a bundled interpreter) or a system command, and both must refuse to
 * escape the app folder.
 */
export function resolveCommandPath(input: {
  command: unknown;
  appRoot: string;
  bundled: boolean;
  platformKey: string;
  field: string;
}): ResolvedServerCommand {
  const { platformKey, appRoot, field } = input;
  const declared = input.command;
  const raw = typeof declared === "string" ? declared : (declared as Record<string, string> | undefined)?.[platformKey];
  if (!raw) {
    throw new AppRuntimeError(
      "runtime_unsupported_platform",
      `该应用未提供 ${platformKey} 平台的 ${field} 命令`,
    );
  }

  if (looksLikePath(raw)) {
    if (path.isAbsolute(raw) && !isInside(appRoot, raw)) {
      throw new AppRuntimeError(
        "runtime_invalid_command",
        `应用包的 ${field} 指向包外路径，已拒绝执行: ${raw}`,
      );
    }
    const absolute = path.resolve(appRoot, raw);
    if (!isInside(appRoot, absolute)) {
      throw new AppRuntimeError(
        "runtime_invalid_command",
        `应用包的 ${field} 指向包外路径，已拒绝执行: ${raw}`,
      );
    }
    return { command: absolute, source: "bundled", platformKey };
  }

  if (input.bundled) {
    throw new AppRuntimeError(
      "runtime_invalid_command",
      `应用声明自带运行时（runtime.bundled: true），但 ${field} 是裸命令 "${raw}"；请改为包内路径`,
    );
  }
  return { command: raw, source: "system", platformKey };
}

export function resolveServerCommand(input: {
  manifest: AppManifest;
  appRoot: string;
  platformKey?: string;
}): ResolvedServerCommand {
  return resolveCommandPath({
    command: input.manifest.server.command,
    appRoot: input.appRoot,
    bundled: input.manifest.runtime?.bundled === true,
    platformKey: input.platformKey ?? currentPlatformKey(),
    field: "server.command",
  });
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  // Windows environment variable names are case-insensitive.
  if (process.platform !== "win32") return undefined;
  const key = Object.keys(env).find((entry) => entry.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
}

export function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a bare command against `PATH`.
 *
 * Windows needs `PATHEXT` (`python.exe`), and the launcher scripts shipped by
 * Node (`npm.cmd`) are files too — so a plain `existsSync(command)` is not enough
 * on either platform.
 */
export function resolveOnPath(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const searchPath = envValue(env, "PATH");
  if (!searchPath) return null;
  const dirs = searchPath.split(path.delimiter).map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"));
  const extensions = process.platform === "win32"
    ? (envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const hasExtension = process.platform === "win32" && path.extname(command) !== "";
  for (const dir of dirs) {
    if (!dir) continue;
    const candidates = hasExtension ? [command] : extensions.map((ext) => `${command}${ext}`);
    for (const candidate of candidates) {
      const full = path.join(dir, candidate);
      if (isExecutableFile(full)) return full;
    }
  }
  return null;
}

/** Package-relative paths read better with forward slashes, on every platform. */
export function displayAppPath(appRoot: string, command: string): string {
  const relative = path.relative(appRoot, command);
  if (!relative || relative.startsWith("..")) return command.replaceAll(path.sep, "/");
  return relative.split(path.sep).join("/");
}

function versionMatches(required: string, actual: string): boolean {
  const wanted = required.trim();
  if (!wanted) return true;
  if (/[<>=^~*]|\s/.test(wanted) || wanted.split(".").length >= 3) {
    const coerced = semver.coerce(actual)?.version;
    if (!coerced) return true;
    try {
      return semver.satisfies(coerced, wanted);
    } catch {
      return true;
    }
  }
  // "3.12" means "3.12.x": the spec declares a minor line, not a range.
  return actual.split(".").slice(0, wanted.split(".").length).join(".") === wanted;
}

function readVersion(command: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      ["--version"],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error && !stdout && !stderr) {
          resolve(null);
          return;
        }
        const text = `${stdout}\n${stderr}`;
        const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
        resolve(match ? match[0] : null);
      },
    );
  });
}

/** Interpreter kinds whose version can be read with `--version`. */
const VERSION_PROBES = new Set(["python", "node"]);

/**
 * Checks that the resolved command can actually run before any MCP handshake.
 *
 * Version probing only makes sense for a real interpreter: `python -V` and
 * `node -v` say which build is about to run, while a launcher script or a frozen
 * binary has no such flag. Probing during install is what turns "installed fine,
 * red dot in the sidebar" into a 400 that names the version that was found.
 */
export async function assertRuntimeUsable(input: {
  manifest: AppManifest;
  resolved: ResolvedServerCommand;
  appRoot: string;
  checkVersion?: boolean;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<{ command: string; version: string | null }> {
  const { manifest, resolved } = input;
  const label = runtimeLabel(manifest);
  const env = input.env ?? process.env;
  const required = manifest.runtime?.version?.trim();

  if (manifest.runtime?.kind && manifest.runtime.bundled !== true && resolved.source === "system") {
    if (env.CUBY_ALLOW_SYSTEM_RUNTIME?.trim() !== "1") {
      throw new AppRuntimeError(
        "runtime_not_allowed",
        `该应用声明使用系统 ${label} 运行时，仅允许在开发构建中使用；发行版应用必须自带运行时（runtime.bundled: true）`,
      );
    }
  }

  let command = resolved.command;
  if (resolved.source === "system" && !path.isAbsolute(command)) {
    const found = resolveOnPath(command, env);
    if (!found) {
      throw new AppRuntimeError(
        "runtime_missing",
        `未在 PATH 中找到 ${label} 命令 “${command}”${required ? `（需要 ${required}）` : ""}；请安装后重试，或改用自带运行时的应用包`,
      );
    }
    command = found;
  }

  if (!existsSync(command)) {
    throw new AppRuntimeError(
      "runtime_missing",
      resolved.source === "bundled"
        ? `应用包缺少 ${resolved.platformKey} 平台的 ${label}：${displayAppPath(input.appRoot, command)}`
        : `未找到 ${label}：${command}`,
    );
  }
  if (!isExecutableFile(command)) {
    throw new AppRuntimeError(
      "runtime_not_executable",
      `${label} 文件无法执行（缺少执行权限或不是普通文件）：${displayAppPath(input.appRoot, command)}`,
    );
  }

  const kind = manifest.runtime?.kind;
  if (input.checkVersion === false || !required || !kind || !VERSION_PROBES.has(kind)) {
    return { command, version: null };
  }

  const version = await readVersion(command, input.timeoutMs ?? 5000);
  if (!version) {
    // An interpreter that cannot answer `--version` cannot serve MCP either, so
    // this is a real failure — with the escape hatch spelled out, because a
    // launcher script wrapping the interpreter legitimately has no such flag.
    throw new AppRuntimeError(
      "runtime_version",
      `${label} 无法通过 --version 报告版本（${resolved.source === "bundled" ? displayAppPath(input.appRoot, command) : command}）；`
        + `若启动命令不是解释器本身，请去掉 runtime.version`,
    );
  }
  if (!versionMatches(required, version)) {
    throw new AppRuntimeError(
      "runtime_version",
      `需要 ${label} ${required}，当前为 ${version}（${command}）`,
    );
  }
  return { command, version };
}

/** Turns a raw spawn/protocol failure into something worth showing in the UI. */
export function describeAppStartFailure(error: unknown, command?: string): string {
  if (error instanceof AppRuntimeError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (/Connection closed/i.test(message)) {
    return [
      "应用进程启动后立即退出",
      command ? `（命令：${command}）` : "",
      "，常见原因是缺少系统依赖库、可执行文件架构不匹配，或启动脚本第一行就报错",
    ].join("");
  }
  if (/ENOENT/i.test(message)) {
    return `未找到可执行文件${command ? `：${command}` : ""}，请确认运行时已随包提供或已安装`;
  }
  if (/EACCES|not executable/i.test(message)) {
    return `可执行文件没有执行权限${command ? `：${command}` : ""}`;
  }
  return message;
}
