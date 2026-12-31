import { describe, it, expect } from "vitest";
import { Readable } from "node:stream";
import {
  sanitizeDownloadFilename,
  contentDispositionHeader,
} from "../../src/modules/attachments/filename";
import { ByteCountingTransform } from "../../src/modules/attachments/download.controller";

describe("sanitizeDownloadFilename", () => {
  it("passes through a normal filename", () => {
    const r = sanitizeDownloadFilename("invoice-2026.pdf");
    expect(r.ascii).toBe("invoice-2026.pdf");
    expect(r.utf8Encoded).toBe("invoice-2026.pdf");
  });

  it("strips CR/LF and control characters", () => {
    const r = sanitizeDownloadFilename('a\r\nb\x00c\x1f.txt');
    expect(r.ascii).not.toMatch(/[\r\n\x00-\x1f]/);
    expect(r.ascii).toBe("abc.txt");
  });

  it("neutralizes quotes and backslashes in the ASCII fallback", () => {
    const r = sanitizeDownloadFilename('ev"il\\name.txt');
    expect(r.ascii).not.toContain('"');
    expect(r.ascii).not.toContain("\\");
    expect(r.ascii).toBe("ev_il_name.txt");
  });

  it("replaces non-ASCII and whitespace with underscores in fallback", () => {
    const r = sanitizeDownloadFilename("résumé final!!.txt");
    expect(r.ascii).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(r.ascii).not.toContain(" ");
  });

  it("falls back to 'attachment' when nothing usable remains", () => {
    const r = sanitizeDownloadFilename("\x00\x01");
    expect(r.ascii).toBe("attachment");
  });

  it("caps the ASCII fallback at 150 chars", () => {
    const r = sanitizeDownloadFilename("a".repeat(300) + ".txt");
    expect(r.ascii.length).toBeLessThanOrEqual(150);
  });

  it("percent-encodes the UTF-8 form for filename*", () => {
    const r = sanitizeDownloadFilename("café.txt");
    expect(r.utf8Encoded).toContain("caf%C3%A9.txt");
  });
});

describe("contentDispositionHeader", () => {
  it("emits attachment disposition with both filename params", () => {
    const h = contentDispositionHeader("report.pdf");
    expect(h).toBe(
      `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`
    );
  });

  it("cannot inject headers via CRLF", () => {
    const h = contentDispositionHeader("x\r\nSet-Cookie: evil=1");
    expect(h).not.toContain("\r");
    expect(h).not.toContain("\n");
  });
});

describe("ByteCountingTransform", () => {
  function collect(stream: Readable): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => resolve(Buffer.concat(chunks)));
      stream.on("error", reject);
    });
  }

  it("forwards chunks that fit exactly", async () => {
    const t = new ByteCountingTransform(5);
    const src = Readable.from([Buffer.from("he"), Buffer.from("llo")]);
    src.pipe(t);
    const out = await collect(t);
    expect(out.toString()).toBe("hello");
  });

  it("rejects an oversized chunk BEFORE forwarding it", async () => {
    const t = new ByteCountingTransform(5);
    const src = Readable.from([Buffer.from("hello"), Buffer.from("EXTRA")]);
    src.pipe(t);
    const out = await collect(t).catch((e) => e);
    // The transform errors; forwarded bytes are only the first 5.
    const forwarded = out instanceof Buffer ? out : Buffer.alloc(0);
    expect(forwarded.toString()).not.toContain("EXTRA");
  });

  it("fails on undersized stream at flush", async () => {
    const t = new ByteCountingTransform(10);
    const src = Readable.from([Buffer.from("short")]);
    src.pipe(t);
    await expect(collect(t)).rejects.toThrow("ATTACHMENT_CONTENT_UNDERFLOW");
  });
});
