import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, open, rename, stat } from "node:fs/promises";
import path from "node:path";
import type { AppRoots } from "./roots.js";

/**
 * Per-app stderr logs.
 *
 * An app server that dies during `initialize` writes its real explanation — a
 * Python traceback, a missing shared library — to stderr, and the MCP client
 * only sees `Connection closed`. Keeping stderr on disk is what turns that into
 * something the user (and we) can read afterwards.
 */

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const TAIL_BYTES = 4 * 1024;

/**
 * Logs live beside `app-data`, never inside it: the app directory is replaced on
 * upgrade, and the traceback worth reading is usually from the run before it.
 */
export function appLogDir(roots: AppRoots): string {
  return path.join(path.dirname(roots.data), "logs", "apps");
}

export function appLogPath(roots: AppRoots, appId: string): string {
  const safe = appId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(appLogDir(roots), `${safe}.log`);
}

/**
 * Opens the log for append, rotating one generation when it grows too large.
 *
 * A server stuck in a restart loop can write forever, and an unbounded log is
 * worse than no log: it fills the disk and the tail becomes unreadable.
 */
export async function openAppLog(file: string): Promise<WriteStream | null> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const size = await stat(file).then((value) => value.size, () => 0);
    if (size > MAX_LOG_BYTES) {
      await rename(file, `${file}.1`).catch(() => undefined);
    }
    return createWriteStream(file, { flags: "a" });
  } catch {
    // A log is diagnostics, never a reason to fail a start.
    return null;
  }
}

/** Last few KB of the log, or an empty string when there is nothing useful. */
export async function readAppLogTail(file: string, maxBytes = TAIL_BYTES): Promise<string> {
  let handle;
  try {
    handle = await open(file, "r");
    const { size } = await handle.stat();
    if (!size) return "";
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer
      .toString("utf8")
      // A partial first line is worse than no line: it looks like a corrupt message.
      .replace(/^[^\n]*\n?/, start > 0 ? "" : "$&")
      .trim();
  } catch {
    return "";
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
