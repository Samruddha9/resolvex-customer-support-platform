/**
 * Stage 6D.3 — magic-byte inspection + executable screen
 * (contract §16.4/§16.5). Internal sniffer — no file-type dependency
 * (NR-3 owner gate: file-type unapproved; internal sniffer is the
 * contract-sanctioned alternative, §16.5 "file-type (D8) or internal sniffer").
 */

import type { AllowedFormat } from "./mime-map";

const EXEC_SCAN_BYTES = 4096;

// §16.4 Check A — executable signatures ANYWHERE in first 4096 bytes.
const EXEC_MAGIC_ANYWHERE: { name: string; bytes: number[] }[] = [
  { name: "MZ", bytes: [0x4d, 0x5a] },
  { name: "ELF", bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { name: "Mach-O32BE", bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { name: "Mach-O64BE", bytes: [0xfe, 0xed, 0xfa, 0xcf] },
  { name: "Mach-O32LE", bytes: [0xce, 0xfa, 0xed, 0xfe] },
  { name: "Mach-O64LE", bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { name: "fat-binary", bytes: [0xca, 0xfe, 0xba, 0xbe] },
  { name: "fat-binary-rev", bytes: [0xbe, 0xba, 0xfe, 0xca] },
];

/** §16.4 Check A — executable signatures. Shebang only at offset 0. */
export function hasExecutableSignature(buf: Buffer): boolean {
  const head = buf.subarray(0, Math.min(buf.length, EXEC_SCAN_BYTES));
  for (const sig of EXEC_MAGIC_ANYWHERE) {
    outer: for (let i = 0; i + sig.bytes.length <= head.length; i++) {
      for (let j = 0; j < sig.bytes.length; j++) {
        if (head[i + j] !== sig.bytes[j]) continue outer;
      }
      return true;
    }
  }
  // Shebang #! — offset 0 ONLY.
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) return true;
  return false;
}

export type SniffResult =
  | { kind: "signature"; format: AllowedFormat }
  | { kind: "none" };

/**
 * §16.5/§17 signature sniff. TXT has no signature — detected by elimination
 * downstream (caller falls back to §16.6 TXT validation).
 */
export function sniffSignature(buf: Buffer): SniffResult {
  // PDF — "%PDF-" within first 1024 bytes (§17).
  const pdfIdx = buf.subarray(0, Math.min(buf.length, 1024)).indexOf("%PDF-");
  if (pdfIdx >= 0) return { kind: "signature", format: "pdf" };

  // JPEG — FF D8 FF at offset 0.
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: "signature", format: "jpg" };
  }

  // PNG — 8-byte signature.
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length >= 8 && PNG_SIG.every((b, i) => buf[i] === b)) {
    return { kind: "signature", format: "png" };
  }

  // WebP — "RIFF"...."WEBP".
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("latin1") === "RIFF" &&
    buf.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return { kind: "signature", format: "webp" };
  }

  // DOCX/ZIP — "PK\x03\x04" at offset 0 → docx candidate (structural §16.7
  // decides; currently gated → reject per §16.7.6).
  if (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  ) {
    return { kind: "signature", format: "docx" };
  }

  return { kind: "none" };
}
