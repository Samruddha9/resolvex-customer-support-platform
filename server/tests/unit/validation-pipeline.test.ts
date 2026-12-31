import { describe, it, expect } from "vitest";
import { computeRequestFingerprint } from "../../src/lib/validation/fingerprint";
import { sanitizeFilename } from "../../src/lib/validation/filename";
import { validateTxt } from "../../src/lib/validation/txt";
import { sniffSignature, hasExecutableSignature } from "../../src/lib/validation/magic";
import { validateUpload } from "../../src/lib/validation";
import { TOMBSTONE_MAGIC } from "../../src/integrations/storage/tombstone";

// Minimal real-format fixtures.
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(10), Buffer.from([0xff, 0xd9])]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.alloc(13),
  Buffer.from([0, 0, 0, 0]), Buffer.from("IEND"), Buffer.from([0xae, 0x42, 0x60, 0x82]),
]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"), Buffer.from([0x10, 0, 0, 0]), Buffer.from("WEBP"), Buffer.from("VP8 "), Buffer.alloc(4),
]);
const TXT = Buffer.from("hello world\nplain text\n");

describe("D72 fingerprint vectors (§16.9)", () => {
  it("V0 — empty file list", () => {
    expect(computeRequestFingerprint([])).toBe(
      "d2f86a63308bdac0b5054bb43ef94346a235967851a43d5487432c19c18d996a"
    );
  });
  it("V1 — one file", () => {
    expect(
      computeRequestFingerprint([
        { name: "notes.txt", mime: "text/plain", content: Buffer.from("hello world") },
      ])
    ).toBe("dca9ac3421ebda83dbdb3ae97bec59e7f214c78d6854a5a4882af0fc2c4a123a");
  });
  it("V2 — two files", () => {
    expect(
      computeRequestFingerprint([
        { name: "a.txt", mime: "text/plain", content: Buffer.from("alpha") },
        { name: "b.pdf", mime: "application/pdf", content: Buffer.from("%PDF-1.4") },
      ])
    ).toBe("7d4698db002f6611a9040f96a6c3d6e69a12e3137dd27e2359a8fbfa3ee7528b");
  });
});

describe("filename (§16.2)", () => {
  it("accepts normal names, strips path", () => {
    expect(sanitizeFilename("report.pdf")).toEqual({ ok: true, sanitized: "report.pdf" });
    expect(sanitizeFilename("a/b/c.txt")).toEqual({ ok: true, sanitized: "c.txt" });
    expect(sanitizeFilename("a\\b\\d.png")).toEqual({ ok: true, sanitized: "d.png" });
  });
  it("rejects empty, control chars, dot names, >255 cps", () => {
    expect(sanitizeFilename("").ok).toBe(false);
    expect(sanitizeFilename("a\nb.txt").ok).toBe(false);
    expect(sanitizeFilename("a\0b.txt").ok).toBe(false);
    expect(sanitizeFilename("..").ok).toBe(false);
    expect(sanitizeFilename(".").ok).toBe(false);
    expect(sanitizeFilename("x".repeat(256) + ".txt").ok).toBe(false);
    expect(sanitizeFilename("x".repeat(250) + ".txt").ok).toBe(true);
  });
});

describe("TXT (§16.6)", () => {
  it("accepts plain UTF-8 with allowed controls", () => {
    expect(validateTxt(Buffer.from("a\tb\nc\rd"))).toEqual({ ok: true });
  });
  it("rejects invalid UTF-8 and prohibited controls", () => {
    expect(validateTxt(Buffer.from([0xff, 0xfe, 0x41])).ok).toBe(false);
    expect(validateTxt(Buffer.from([0x41, 0x00, 0x42])).ok).toBe(false);
    expect(validateTxt(Buffer.from([0x41, 0x0b, 0x42])).ok).toBe(false);
    expect(validateTxt(Buffer.from([0x41, 0x1f, 0x42])).ok).toBe(false);
    // U+007F and U+0085 (C1) rejected
    expect(validateTxt(Buffer.from([0x61,0xc2,0x85,0x62])).ok).toBe(false);
    expect(validateTxt(Buffer.from([0x61, 0x7f, 0x62])).ok).toBe(false);
  });
});

describe("magic + executable screen (§16.4/§16.5)", () => {
  it("sniffs signatures", () => {
    expect(sniffSignature(PDF)).toEqual({ kind: "signature", format: "pdf" });
    expect(sniffSignature(JPEG).kind).toBe("signature");
    expect(sniffSignature(PNG).kind).toBe("signature");
    expect(sniffSignature(WEBP).kind).toBe("signature");
    expect(sniffSignature(TXT)).toEqual({ kind: "none" });
  });
  it("executable signatures anywhere in first 4KB", () => {
    expect(hasExecutableSignature(Buffer.from([0x4d, 0x5a, 0x90, 0x00]))).toBe(true);
    const padded = Buffer.concat([Buffer.alloc(2000, 0x41), Buffer.from([0x7f, 0x45, 0x4c, 0x46])]);
    expect(hasExecutableSignature(padded)).toBe(true); // ELF magic at offset 2000
    expect(hasExecutableSignature(Buffer.from("#!/bin/sh\necho hi"))).toBe(true); // shebang @0
    const lateShebang = Buffer.concat([Buffer.alloc(10, 0x41), Buffer.from("#!x")]);
    expect(hasExecutableSignature(lateShebang)).toBe(false); // #! not at offset 0
    expect(hasExecutableSignature(TXT)).toBe(false);
  });
});

describe("pipeline (§16.1)", () => {
  it("accepts a valid TXT", () => {
    const r = validateUpload({
      data: TXT,
      filename: "notes.txt",
      declaredMime: "text/plain",
      declaredSize: TXT.length,
    });
    expect(r).toMatchObject({ ok: true, verifiedMime: "text/plain", sizeBytes: TXT.length });
  });
  it("accepts a valid PDF", () => {
    const r = validateUpload({
      data: PDF,
      filename: "doc.pdf",
      declaredMime: "application/pdf",
    });
    expect(r.ok).toBe(true);
  });
  it("rejects reserved tombstone magic (§12.1 collision)", () => {
    const evil = Buffer.concat([TOMBSTONE_MAGIC, Buffer.alloc(40)]);
    const r = validateUpload({ data: evil, filename: "x.txt", declaredMime: "text/plain" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.stage).toBe("reserved-magic");
  });
  it("rejects declared/actual size mismatch", () => {
    const r = validateUpload({
      data: TXT,
      filename: "n.txt",
      declaredMime: "text/plain",
      declaredSize: TXT.length + 1,
    });
    expect(r.ok).toBe(false);
  });
  it("rejects ext/MIME/signature disagreement", () => {
    const r = validateUpload({ data: PDF, filename: "doc.txt", declaredMime: "text/plain" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.stage).toBe("agreement");
    const r2 = validateUpload({ data: TXT, filename: "doc.pdf", declaredMime: "application/pdf" });
    expect(r2.ok).toBe(false);
  });
  it("rejects executable content even with valid container", () => {
    const mz = Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(100)]);
    const r = validateUpload({ data: mz, filename: "a.txt", declaredMime: "text/plain" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.stage).toBe("executable-screen");
  });
  it("rejects DOCX — dependency-gated fail-closed (§16.7.6)", () => {
    // Minimal PK\x03\x04 header — signature passes, structure is gated.
    const fake = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100)]);
    const r = validateUpload({
      data: fake,
      filename: "doc.docx",
      declaredMime:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.stage).toBe("structural-docx");
  });
  it("rejects truncated structural violations", () => {
    const noEof = Buffer.from("%PDF-1.4\nno eof marker here");
    const r = validateUpload({ data: noEof, filename: "x.pdf", declaredMime: "application/pdf" });
    expect(r.ok).toBe(false);
    const noIend = PNG.subarray(0, PNG.length - 12);
    const r2 = validateUpload({ data: noIend, filename: "x.png", declaredMime: "image/png" });
    expect(r2.ok).toBe(false);
  });
});
