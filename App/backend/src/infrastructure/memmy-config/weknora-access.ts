/** WeKnora section of the runtime config. */
import { readFileSync } from "node:fs";
import YAML from "yaml";

export interface WeKnoraSettings {
  /** Normalized base URL, or null when the integration is not configured. */
  baseUrl: string | null;
  /** Whether the integration should run. False without a baseUrl. */
  enabled: boolean;
}

/**
 * Reads the top-level `weknora:` section.
 *
 * A missing file or section means "disabled": the integration is optional and a fresh install
 * must not error. `enabled: false` is honored before the URL is validated, so a disabled section
 * never fails the read (and never skips the cleanup a disabled integration triggers). Any other
 * read failure (permissions, malformed YAML) is reported: treating it as "not configured" would
 * destroy a working link because disabled configuration triggers cleanup.
 */
export async function readWeKnoraSettings(configPath: string): Promise<WeKnoraSettings> {
  let text: string;
  try {
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    if (isNotFound(error)) {
      return { baseUrl: null, enabled: false };
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`weknora: invalid YAML in ${configPath}: ${reason}`);
  }

  const root = record(parsed);
  const section = record(root.weknora);
  const rawBaseUrl = typeof section.baseUrl === "string" ? section.baseUrl.trim() : "";
  if (section.enabled === false) {
    return { baseUrl: rawBaseUrl ? rawBaseUrl.replace(/\/+$/, "") : null, enabled: false };
  }

  if (!rawBaseUrl) {
    return { baseUrl: null, enabled: false };
  }

  let url: URL;
  try {
    url = new URL(rawBaseUrl);
  } catch {
    throw new Error("weknora.baseUrl must be an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("weknora.baseUrl must be an http(s) URL");
  }

  return {
    baseUrl: rawBaseUrl.replace(/\/+$/, ""),
    enabled: true
  };
}

/** Determines whether a read failure means the file does not exist (as opposed to unreadable). */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
