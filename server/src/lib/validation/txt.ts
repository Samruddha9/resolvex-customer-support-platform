/**
 * Stage 6D.3 — TXT validation (contract §16.6).
 * Strict UTF-8 fatal; reject U+0000–08,0B,0C,0E–1F,007F–009F;
 * allow 09,0A,0D; ≤10 MB.
 */

import { LIMITS } from "./limits";

export type TxtResult = { ok: true } | { ok: false; reason: string };

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function validateTxt(buf: Buffer): TxtResult {
  if (buf.length > LIMITS.TXT_MAX_BYTES) {
    return { ok: false, reason: "TXT exceeds 10 MB" };
  }
  let text: string;
  try {
    text = utf8Decoder.decode(buf);
  } catch {
    return { ok: false, reason: "invalid UTF-8" };
  }
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x1f) {
      if (cp === 0x09 || cp === 0x0a || cp === 0x0d) continue;
      return { ok: false, reason: `prohibited control U+${cp.toString(16).padStart(4, "0")}` };
    }
    if (cp >= 0x7f && cp <= 0x9f) {
      return { ok: false, reason: `prohibited control U+${cp.toString(16).padStart(4, "0")}` };
    }
  }
  return { ok: true };
}
