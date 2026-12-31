/**
 * Stage 6D.3 — `[Content_Types].xml` validation (contract §16.7.8).
 *
 * DEPENDENCY GATE: §16.7.8.A requires a conforming namespace-aware XML
 * parser (saxes-class candidate) — NOT approved/installed (NR-10/F-V5).
 * The normative requirements (exact content-types namespace URI, entity
 * policy, encoding model, CDATA/comment rules, numeric-char-ref Char
 * model, exactly-one qualifying Override) are contract-defined in v1.3
 * §16.7.8.A and remain UNVERIFIED against any library.
 *
 * This module is unreachable in the current pipeline because docx.ts
 * rejects DOCX upstream (§16.7.6). It exists so the gated boundary is
 * explicit and cannot be bypassed silently: any caller receives a
 * fail-closed rejection, never a pass.
 */

export type ContentTypesResult =
  | { ok: true }
  | { ok: false; reason: string; gated: boolean };

export const OPC_CONTENT_TYPES_NS =
  "http://schemas.openxmlformats.org/package/2006/content-types";

export function validateContentTypesXml(_buf: Buffer): ContentTypesResult {
  return {
    ok: false,
    gated: true,
    reason:
      "Content-types XML validation gated: no approved XML parser " +
      "(§16.7.8 requirements normative, library capabilities UNVERIFIED)",
  };
}
