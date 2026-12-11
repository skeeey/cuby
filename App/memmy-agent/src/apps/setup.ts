import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import type { AppManifest } from "@memmy/local-api-contracts";
import {
  AppRuntimeError,
  currentPlatformKey,
  displayAppPath,
  isExecutableFile,
  resolveCommandPath,
  resolveOnPath,
  type ResolvedServerCommand,
} from "./runtime-probe.js";

/** How long a package may spend bootstrapping itself. */
export const DEFAULT_SETUP_TIMEOUT_MS = 300_000;

/** Setup output is only ever shown to people, so keep the last screenful. */
const OUTPUT_TAIL_BYTES = 8 * 1024;

export class AppSetupError extends Error {
  readonly exitCode: number | null;
  readonly output: string;

  constructor(message: string, options: { exitCode?: number | null; output?: string } = {}) {
    super(message);
    this.name = "AppSetupError";
    this.exitCode = options.exitCode ?? null;
    this.output = options.output ?? "";
  }
}

/**
 * Resolves `setup.command` without running it.
 *
 * Called on the staging directory, before anything is swapped in: a package that
 * names a bootstrap script it forgot to ship should be a 400, not a failed
 * install that leaves the user's previous version rolled back for no reason.
 */
export function resolveSetupCommand(input: {
  manifest: AppManifest;
  appRoot: string;
  platformKey?: string;
}): ResolvedServerCommand {
  const setup = input.manifest.setup;
  if (!setup) throw new AppRuntimeError("runtime_invalid_command", "该应用没有 setup 配置");
  return resolveCommandPath({
    command: setup.command,
    appRoot: input.appRoot,
    bundled: input.manifest.runtime?.bundled === true,
    platformKey: input.platformKey ?? currentPlatformKey(),
    field: "setup.command",
  });
}

/** `setup.command` must exist and be runnable, or the package is broken. */
export function assertSetupUsable(input: {
  manifest: AppManifest;
  appRoot: string;
  env?: NodeJS.ProcessEnv;
}): void {
  const resolved = resolveSetupCommand(input);
  let command = resolved.command;
  if (resolved.source === "system" && !path.isAbsolute(command)) {
    const found = resolveOnPath(command, input.env ?? process.env);
    if (!found) {
      throw new AppRuntimeError(
        "runtime_missing",
        `应用初始化需要系统命令 “${command}”，但未在 PATH 中找到`,
      );
    }
    command = found;
  }
  if (!isExecutableFile(command)) {
    throw new AppRuntimeError(
      "runtime_missing",
      `应用包缺少初始化脚本 ${displayAppPath(input.appRoot, command)}，或该文件不可执行`,
    );
  }
}

type TailBuffer = {
  push(chunk: string): void;
  text(): string;
};

function tailBuffer(limit: number): TailBuffer {
  let value = "";
  return {
    push(chunk: string) {
      value = (value + chunk).slice(-limit);
    },
    text(): string {
      return value.trim();
    },
  };
}

function quoteWindowsArg(value: string): string {
  if (!/[\s"^&|<>()]/.test(value)) return value;
  // cmd.exe escapes an inner quote by doubling it; backslash is not an escape
  // character there, so `\"` would reach the child verbatim.
  return `"${value.replace(/"/g, '""')}"`;
}

/** `.cmd` / `.bat` (npm, pip wrappers) can only be launched through a shell. */
function requiresShell(command: string): boolean {
  if (process.platform !== "win32") return false;
  return [".cmd", ".bat"].includes(path.extname(command).toLowerCase());
}

function killTree(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    // Negative pid targets the process group; setup may spawn its own children.
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Runs `setup` once, in the app's final installed directory.
 *
 * Running after the swap (rather than in staging) is deliberate: a venv writes
 * its own absolute path into `pyvenv.cfg` and shebangs, and `pip --target`
 * records the prefix. Doing it in a temporary folder that is then renamed
 * produces an install that only breaks later, on start.
 *
 * Callers must roll the directory back when this throws.
 */
export async function runSetupHook(input: {
  manifest: AppManifest;
  appRoot: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  log?: (line: string) => void;
}): Promise<{ durationMs: number; output: string }> {
  const setup = input.manifest.setup;
  if (!setup) return { durationMs: 0, output: "" };

  const resolved = resolveSetupCommand(input);
  const baseEnv = input.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    // Convenience for scripts that would otherwise need placeholder plumbing.
    APP_ROOT: input.appRoot,
    ...(baseEnv.CUBY_USER_DATA ? { CUBY_USER_DATA: baseEnv.CUBY_USER_DATA } : {}),
  };
  for (const [key, value] of Object.entries(setup.env ?? {})) {
    env[key] = value.replace(/\$\{APP_ROOT\}/g, input.appRoot);
  }

  let command = resolved.command;
  if (resolved.source === "system" && !path.isAbsolute(command)) {
    const found = resolveOnPath(command, env);
    if (!found) {
      throw new AppSetupError(`应用初始化需要系统命令 “${command}”，但未在 PATH 中找到`);
    }
    command = found;
  }

  const args = (setup.args ?? []).map((arg) => arg.replace(/\$\{APP_ROOT\}/g, input.appRoot));
  const cwd = setup.cwd
    ? path.resolve(input.appRoot, setup.cwd.replace(/\$\{APP_ROOT\}/g, input.appRoot))
    : input.appRoot;
  const timeoutMs = input.timeoutMs
    ?? (setup.timeout ? setup.timeout * 1000 : DEFAULT_SETUP_TIMEOUT_MS);
  const label = displayAppPath(input.appRoot, command);

  const useShell = requiresShell(command);
  const startedAt = Date.now();
  const stdout = tailBuffer(OUTPUT_TAIL_BYTES);
  const stderr = tailBuffer(OUTPUT_TAIL_BYTES);

  const child = spawn(
    useShell ? quoteWindowsArg(command) : command,
    useShell ? args.map(quoteWindowsArg) : args,
    {
      cwd,
      env,
      shell: useShell,
      windowsHide: true,
      // A process group lets the timeout kill pip/npm's grandchildren too.
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout.push(chunk);
    input.log?.(`[apps] setup ${label}: ${chunk.trimEnd()}`);
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr.push(chunk);
    input.log?.(`[apps] setup ${label}: ${chunk.trimEnd()}`);
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child, "SIGKILL");
  }, timeoutMs);
  timer.unref?.();

  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(
    (resolve) => {
      child.once("error", (error) => resolve({ code: null, signal: null, error }));
      child.once("close", (code, signal) => resolve({ code, signal }));
    },
  ).finally(() => clearTimeout(timer));

  const durationMs = Date.now() - startedAt;
  const output = stderr.text() || stdout.text();

  if (timedOut) {
    throw new AppSetupError(
      `应用初始化脚本超时（${Math.round(timeoutMs / 1000)}s，命令：${label}）${output ? `：\n${output}` : ""}`,
      { exitCode: null, output },
    );
  }
  if (exit.error) {
    const message = exit.error.message;
    if (/ENOENT/i.test(message)) {
      throw new AppSetupError(`找不到初始化脚本：${label}`, { output });
    }
    if (/EACCES|not executable/i.test(message)) {
      throw new AppSetupError(`初始化脚本没有执行权限：${label}`, { output });
    }
    throw new AppSetupError(`应用初始化脚本无法启动（${label}）：${message}`, { output });
  }
  if (exit.code !== 0) {
    throw new AppSetupError(
      `应用初始化脚本执行失败（命令：${label}，退出码 ${exit.code ?? "signal"}）${output ? `：\n${output}` : ""}`,
      { exitCode: exit.code, output },
    );
  }

  return { durationMs, output };
}
