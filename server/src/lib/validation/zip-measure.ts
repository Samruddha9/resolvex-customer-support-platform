/**
 * Stage 6D.3 — DOCX compressed-byte measurement layer (contract §16.7).
 *
 * DEPENDENCY GATE / F-V4 (NR-9): the §16.7 measurement contract requires
 * (a) `yauzl`-class CD enumeration (unapproved) and (b) a consumed-byte
 * accounting engine whose `B_consumed` semantics are proven by the
 * §16.7.1.3 verification vector (UNVERIFIED). The contract PROHIBITS
 * writing a custom inflate/ZIP parser merely to preserve DOCX support
 * (§16.7.6) and PROHIBITS declared-size approximation or signature-only
 * boundary detection.
 *
 * This module therefore exposes the gated entry point only. When the
 * dependencies are approved and F-V4 semantics are proven, the real
 * implementation lands here: bounded LFH/CD/descriptor/next-structure/
 * ZIP64 reader implementing §16.7.4.2 precedence, C2 CD-ordering,
 * C1 adjacency — NOT a general-purpose ZIP framework.
 */

export type ZipMeasureResult =
  | { ok: true }
  | { ok: false; reason: string; gated: boolean };

export function measureDocxEntries(_archivePath: string): Promise<ZipMeasureResult> {
  return Promise.resolve({
    ok: false,
    gated: true,
    reason:
      "ZIP measurement gated: yauzl unapproved and §16.7.1.3 consumed-byte " +
      "semantics unverified (F-V4) — fail-closed per §16.7.6",
  });
}
