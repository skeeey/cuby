/**
 * One safe path segment for a peer-supplied attachment name.
 *
 * Every inbound channel receives filenames it does not control: Feishu sends
 * `body.file_name`, Discord `attachment.filename`, Matrix `event.body`, and so on.
 * Those names are joined onto a media directory, so anything that can climb a
 * level or change the directory is a path bug, not a cosmetic one.
 *
 * This replaces the per-channel copies of
 * `path.basename(name).replace(/[^\w.\-]+/g, "_")`, which had two holes:
 *
 * 1. `path.basename` splits on the *running* platform. On POSIX a Windows-style
 *    `..\evil.png` is a single legal filename and survives whole, so the same
 *    input sanitized to `evil.png` on Windows and `.._evil.png` on macOS.
 * 2. A name made only of dots survived — `".."` is a valid basename — and
 *    `path.join(mediaDir, "..")` points at the parent directory.
 */
export type SafeAttachmentNameOptions = {
  /**
   * Keep letters and digits from any script. Off by default because the
   * historical channels were ASCII-only and their filenames are already in the
   * wild; channels that expect CJK names opt in.
   */
  unicode?: boolean;
  /** Extra literal characters to keep, e.g. matrix's `()[]（）【】`. */
  extra?: string;
};

const ASCII_NAME_CHARS = /[A-Za-z0-9._-]/;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
/**
 * Dots and whitespace only. Underscores are excluded on purpose: an all-ASCII
 * sanitize turns `报表.png` into `__.png`, and stripping the underscore too would
 * leave `png` — the extension would be gone. Dots are stripped because a leading
 * `..` reads as traversal even though the split above already removed separators.
 */
const LEADING_OR_TRAILING_DOTS = /^[.\s]+|[.\s]+$/g;

/**
 * @param fallback returned when nothing usable survives. An empty fallback is
 *   allowed: callers that apply their own default (`safeName || DEFAULT`) rely on
 *   getting `""` back rather than a name they did not choose.
 */
export function safeAttachmentName(
  name: string | null | undefined,
  fallback: string,
  options: SafeAttachmentNameOptions = {},
): string {
  const raw = String(name ?? "").trim();
  if (!raw) return fallback;

  // Both separators, regardless of platform: a Windows peer talking to a macOS
  // build still means "the last path component".
  const base = (raw.split(/[\\/]/).pop() ?? "").trim();
  if (!base) return fallback;

  const extra = new Set(options.extra ? [...options.extra] : []);
  let safe = "";
  for (const char of base) {
    const allowed = ASCII_NAME_CHARS.test(char)
      || extra.has(char)
      || (options.unicode === true && LETTER_OR_NUMBER.test(char));
    safe += allowed ? char : "_";
  }

  safe = safe.replace(/_+/g, "_").replace(LEADING_OR_TRAILING_DOTS, "");
  // Dots alone carry no name and `path.join(dir, "..")` would point at the parent.
  if (!safe || /^[.]+$/.test(safe)) return fallback;
  return safe;
}
