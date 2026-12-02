/** WeKnora section of the runtime config. */
import { readFileSync } from "node:fs";
import YAML from "yaml";

/**
 * Hosted WeKnora used when neither the config file nor the environment names one.
 *
 * Currently the test deployment: releases are validated against it before a production domain is
 * settled. Changing this value is the whole migration — a stored credential whose `baseUrl` no
 * longer matches is not reused, so the next successful link exchanges for a fresh endpoint and
 * rewrites `tools.mcpServers.weknora` on its own.
 */
export const DEFAULT_WEKNORA_BASE_URL = "https://test.cuberouter.com";

/** Overrides `weknora.baseUrl` for builds that do not ship a config file (e.g. local testing). */
export const WEKNORA_BASE_URL_ENV = "CUBY_WEKNORA_BASE_URL";

export interface WeKnoraSettings {
  /** Normalized base URL, or null when the integration is not configured. */
  baseUrl: string | null;
  /** Whether the integration should run. False only when the section says `enabled: false`. */
  enabled: boolean;
}

/**
 * Resolves the WeKnora base URL: the config file wins, then `CUBY_WEKNORA_BASE_URL`, then
 * {@link DEFAULT_WEKNORA_BASE_URL}. `enabled: false` is an explicit opt-out and wins over the
 * environment too.
 *
 * A missing file or section means "not configured by this file", not "disabled": the default
 * keeps the integration on for a fresh install. `enabled: false` is honored before the URL is
 * validated, so a disabled section never fails the read (and never skips the cleanup a disabled
 * integration triggers). Any other read failure (permissions, malformed YAML) is reported:
 * treating it as "not configured" would destroy a working link because disabled configuration
 * triggers cleanup.
 */
export async function readWeKnoraSettings(
  configPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): Promise<WeKnoraSettings> {
  let text: string | null = null;
  if (configPath) {
    try {
      text = readFileSync(configPath, "utf8");
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }

  let parsed: unknown;
  if (text !== null) {
    try {
      parsed = YAML.parse(text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`weknora: invalid YAML in ${configPath}: ${reason}`);
    }
  }

  const root = record(parsed);
  const section = record(root.weknora);
  const yamlBaseUrl = typeof section.baseUrl === "string" ? section.baseUrl.trim() : "";
  if (section.enabled === false) {
    return { baseUrl: yamlBaseUrl ? normalizeUrl(yamlBaseUrl) : null, enabled: false };
  }

  const envBaseUrl = (env[WEKNORA_BASE_URL_ENV] ?? "").trim();
  const source = yamlBaseUrl ? "weknora.baseUrl" : envBaseUrl ? WEKNORA_BASE_URL_ENV : "weknora.baseUrl";
  const rawBaseUrl = yamlBaseUrl || envBaseUrl || DEFAULT_WEKNORA_BASE_URL;

  let url: URL;
  try {
    url = new URL(rawBaseUrl);
  } catch {
    throw invalidBaseUrl(source);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalidBaseUrl(source);
  }

  return {
    baseUrl: normalizeUrl(rawBaseUrl),
    enabled: true
  };
}

function invalidBaseUrl(source: string): Error {
  return new Error(`${source} must be an http(s) URL`);
}

function normalizeUrl(value: string): string {
  return value.replace(/\/+$/, "");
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
