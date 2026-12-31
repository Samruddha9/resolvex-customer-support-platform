/**
 * Stage 6D.6 — §9.1 filename sanitization for Content-Disposition.
 *
 * attachment.filename is user-influenced (upload-supplied). Rules:
 *  1. Strip CR/LF and all control characters (header-injection defense).
 *  2. Quoted-string fallback: strip `"` and `\`, cap at 150 chars.
 *  3. ASCII fallback: non-printable-ASCII → `_`, spaces → `_`; empty → "attachment".
 *  4. filename* uses RFC 5987 `UTF-8''` percent-encoding of the sanitized original.
 */

const CONTROL_RE = /[\x00-\x1f\x7f]/g;
const FALLBACK_ALLOWED_RE = /[^A-Za-z0-9._-]/g;
const FALLBACK_MAX = 150;

export interface SafeFilename {
  /** Value for the quoted `filename="..."` parameter. */
  ascii: string;
  /** Percent-encoded value for `filename*=UTF-8''...`. */
  utf8Encoded: string;
}

export function sanitizeDownloadFilename(raw: string): SafeFilename {
  const noControl = raw.replace(CONTROL_RE, "").trim();

  const asciiCandidate = noControl
    .replace(FALLBACK_ALLOWED_RE, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, FALLBACK_MAX);
  const ascii = asciiCandidate.length > 0 ? asciiCandidate : "attachment";

  const utf8Source = noControl.length > 0 ? noControl : ascii;
  const utf8Encoded = encodeURIComponent(utf8Source).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

  return { ascii, utf8Encoded };
}

export function contentDispositionHeader(raw: string): string {
  const { ascii, utf8Encoded } = sanitizeDownloadFilename(raw);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8Encoded}`;
}
