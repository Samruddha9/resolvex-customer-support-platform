/**
 * Stage 6D.3 — DOCX validation entry point (contract §16.7, §16.7.6).
 *
 * DEPENDENCY GATE (owner decision 2026-12-30): `yauzl` and the XML parser
 * are NOT approved/installed, and the §16.7.1.3 consumed-byte semantics
 * proof (F-V4/NR-9) is UNVERIFIED. Per the contract's normative
 * fail-closed fallback (§16.7.6), DOCX is REJECTED in this stage rather
 * than weakening the measurement boundary. This module therefore performs
 * ONLY the §17 signature check (`PK\x03\x04`, already established by the
 * sniffer) and returns the gated rejection — it does NOT implement any
 * ZIP/XML parsing.
 */

export type DocxResult =
  | { ok: true }
  | { ok: false; reason: string; gated: boolean };

export function validateDocx(_buf: Buffer): DocxResult {
  return {
    ok: false,
    gated: true,
    reason:
      "DOCX validation gated: yauzl/XML-parser dependencies not approved and " +
      "§16.7.1.3 consumed-byte semantics unverified — fail-closed reject per §16.7.6",
  };
}
