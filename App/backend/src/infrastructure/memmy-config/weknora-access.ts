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
 * A missing file/section, an unreadable file, or an empty baseUrl all mean
 * "disabled" rather than an error: the integration is optional and must not
 * break cuby startup. A present but non-http(s) baseUrl is a misconfiguration
 * and is reported, because silently disabling a configured integration would
 * be harder to diagnose.
 */
export async function readWeKnoraSettings(configPath: string): Promise<WeKnoraSettings> {
  let parsed: unknown;
  try {
    parsed = YAML.parse(readFileSync(configPath, "utf8"));
  } catch {
    return { baseUrl: null, enabled: false };
  }

  const root = record(parsed);
  const section = record(root.weknora);
  const rawBaseUrl = typeof section.baseUrl === "string" ? section.baseUrl.trim() : "";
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
    enabled: section.enabled !== false
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
