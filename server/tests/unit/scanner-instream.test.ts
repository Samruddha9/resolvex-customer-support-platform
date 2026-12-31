import { describe, it, expect, afterEach } from "vitest";
import net from "node:net";
import tls from "node:tls";
import { Readable } from "node:stream";
import { openInstreamSession } from "../../src/integrations/scanner/clamd-instream";
import {
  MAX_SCAN_BYTES,
  ScannerConnectError,
} from "../../src/integrations/scanner/types";
import type { ScannerTlsConfig } from "../../src/integrations/scanner/types";
import {
  clamdReply,
  fixture,
  startStubClamd,
  streamOf,
  TEST_IDENTITIES,
  tlsConfig,
} from "../helpers/scanner-tls-stub";
import type { StubClamd } from "../helpers/scanner-tls-stub";

let stub: StubClamd | null = null;

afterEach(async () => {
  if (stub) {
    await stub.close();
    stub = null;
  }
});

const open = async (cfg: ScannerTlsConfig) => {
  const session = await openInstreamSession(cfg);
  return session;
};

/** Assert the raw INSTREAM wire format: nINSTREAM\n + u32BE frames + 0 term. */
function assertInstreamFraming(raw: Buffer, expectedPayload: number) {
  const nl = raw.indexOf(0x0a);
  expect(nl).toBe(9); // "nINSTREAM\n" is exactly 10 bytes → \n at index 9
  expect(raw.subarray(0, nl).toString("ascii")).toBe("nINSTREAM");
  let off = nl + 1;
  let total = 0;
  let frames = 0;
  for (;;) {
    expect(raw.length - off).toBeGreaterThanOrEqual(4);
    const len = raw.readUInt32BE(off);
    off += 4;
    if (len === 0) break;
    expect(len).toBeLessThanOrEqual(65_536);
    expect(raw.length - off).toBeGreaterThanOrEqual(len);
    off += len;
    total += len;
    frames += 1;
  }
  expect(off).toBe(raw.length); // no trailing bytes after terminator
  expect(total).toBe(expectedPayload);
  expect(frames).toBeGreaterThanOrEqual(1);
  return frames;
}

describe("6D.5-C INSTREAM transport (stub clamd, real mTLS)", () => {
  it("C-T05/C-T10: clean verdict — framing verified, stream: OK ⇒ clean", async () => {
    stub = await startStubClamd((total, socket, raw) => {
      expect(total).toBe(11);
      assertInstreamFraming(raw, 11);
      clamdReply(socket, "stream: OK");
    });
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: streamOf("hello world"), sizeBytes: 11 });
    expect(out).toEqual({ kind: "clean" });
    await session.close();
  });

  it("C-T11: infected verdict — FOUND maps to infected, signature discarded", async () => {
    stub = await startStubClamd((_t, socket) => {
      clamdReply(socket, "stream: Eicar-Test-Signature FOUND");
    });
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: streamOf("X5O!P%@AP[4"), sizeBytes: 11 });
    // No signature field exists on the outcome — nothing can leak.
    expect(out).toEqual({ kind: "infected" });
    await session.close();
  });

  it("C-T06: 200 KiB payload — 64 KiB chunk bound, backpressure, byte count", async () => {
    const payload = Buffer.alloc(200 * 1024, 0x61);
    stub = await startStubClamd((_t, socket, raw) => {
      const frames = assertInstreamFraming(raw, payload.length);
      expect(frames).toBe(4); // 64K+64K+64K+8K
      clamdReply(socket, "stream: OK");
    });
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: Readable.from([payload]), sizeBytes: payload.length });
    expect(out).toEqual({ kind: "clean" });
    await session.close();
  });

  it("C-T20: openSession sends no application data before scan()", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const session = await open(tlsConfig(stub.port));
    await new Promise((r) => setTimeout(r, 100));
    expect(stub.received.length).toBe(0);
    await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    await session.close();
  });

  it("C-T07: oversize input ⇒ SIZE_REJECTED/consumes, zero bytes transmitted", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({
      source: streamOf("x"),
      sizeBytes: MAX_SCAN_BYTES + 1,
    });
    expect(out).toEqual({ kind: "error", errorClass: "SIZE_REJECTED", consumesAttempt: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(stub.received.length).toBe(0); // rejected before streaming
    await session.close();
  });

  it("C-T08: byte-count mismatch (under/over) ⇒ INTERNAL/consumes", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const s1 = await open(tlsConfig(stub.port));
    expect(await s1.scan({ source: streamOf("12345"), sizeBytes: 10 })).toEqual({
      kind: "error", errorClass: "INTERNAL", consumesAttempt: true,
    });
    await s1.close();
    const s2 = await open(tlsConfig(stub.port));
    expect(await s2.scan({ source: streamOf("1234567890"), sizeBytes: 5 })).toEqual({
      kind: "error", errorClass: "INTERNAL", consumesAttempt: true,
    });
    await s2.close();
  });

  it("invalid sizeBytes metadata ⇒ INTERNAL/not-consumed (pre-command)", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const session = await open(tlsConfig(stub.port));
      const out = await session.scan({ source: streamOf("x"), sizeBytes: bad });
      expect(out).toEqual({ kind: "error", errorClass: "INTERNAL", consumesAttempt: false });
      await session.close();
    }
  });

  it("C-T12: clamd size-limit rejection ⇒ SIZE_REJECTED/consumes", async () => {
    stub = await startStubClamd((_t, socket) =>
      clamdReply(socket, "INSTREAM size limit exceeded. ERROR")
    );
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    expect(out).toEqual({ kind: "error", errorClass: "SIZE_REJECTED", consumesAttempt: true });
    await session.close();
  });

  it("C-T12: malformed and unknown responses ⇒ MALFORMED_RESULT/consumes", async () => {
    for (const reply of ["this is not clamd", "stream: SOMETHING UNRECOGNIZED", ""]) {
      stub = await startStubClamd((_t, socket) => clamdReply(socket, reply));
      const session = await open(tlsConfig(stub.port));
      const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
      expect(out.kind).toBe("error");
      if (out.kind === "error") {
        expect(out.errorClass).toBe("MALFORMED_RESULT");
        expect(out.consumesAttempt).toBe(true);
      }
      await session.close();
      await stub.close();
      stub = null;
    }
  });

  it("C-T12: transport close before response ⇒ PROTOCOL_ERROR/consumes", async () => {
    stub = await startStubClamd((_t, socket) => socket.destroy());
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    expect(out).toEqual({ kind: "error", errorClass: "PROTOCOL_ERROR", consumesAttempt: true });
    await session.close();
  });

  it("oversized response (>4 KiB) ⇒ MALFORMED_RESULT/consumes", async () => {
    stub = await startStubClamd((_t, socket) => {
      socket.write(`${"A".repeat(5 * 1024)}\0`);
    });
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    expect(out).toEqual({ kind: "error", errorClass: "MALFORMED_RESULT", consumesAttempt: true });
    await session.close();
  });

  it("C-T09: scan deadline exceeded ⇒ SCAN_TIMEOUT/consumes", async () => {
    stub = await startStubClamd(() => {
      /* never responds */
    });
    const session = await open(tlsConfig(stub.port, { scanTimeoutMs: 300 }));
    const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    expect(out).toEqual({ kind: "error", errorClass: "SCAN_TIMEOUT", consumesAttempt: true });
    await session.close();
  });

  it("F1/C-T21: socket dies after SC1-window before command write ⇒ INTERNAL/not-consumed (SC0 path)", async () => {
    // Handshake completes, then the server destroys immediately; the
    // client's scan() sees a dead socket before nINSTREAM\n is written.
    const server = tlsServerDestroyAfterHandshake();
    try {
      const port = await server.port;
      const session = await open(tlsConfig(port));
      await new Promise((r) => setTimeout(r, 150)); // let close propagate
      const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
      expect(out).toEqual({ kind: "error", errorClass: "INTERNAL", consumesAttempt: false });
      await session.close();
    } finally {
      await server.close();
    }
  });

  it("F1/C-T22: failure after nINSTREAM\n acceptance consumes the attempt", async () => {
    // Server destroys the socket the moment it sees the command line —
    // post-F1-boundary, so any failure must consume the attempt.
    stub = await startStubClamd((_t, socket) => socket.destroy());
    const session = await open(tlsConfig(stub.port));
    const out = await session.scan({ source: streamOf("payload-data"), sizeBytes: 12 });
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.consumesAttempt).toBe(true);
    await session.close();
  });

  it("single-use: second scan() and closed-session scan() are refundable no-ops", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const session = await open(tlsConfig(stub.port));
    await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    expect(await session.scan({ source: streamOf("x"), sizeBytes: 1 })).toEqual({
      kind: "error", errorClass: "INTERNAL", consumesAttempt: false,
    });
    await session.close();
    const s2 = await open(tlsConfig(stub.port));
    await s2.close();
    expect(await s2.scan({ source: streamOf("x"), sizeBytes: 1 })).toEqual({
      kind: "error", errorClass: "INTERNAL", consumesAttempt: false,
    });
  });

  it("close() is idempotent", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const session = await open(tlsConfig(stub.port));
    await session.close();
    await session.close();
  });
});

describe("6D.5-C TLS/mTLS enforcement (C-T01–C-T03, C-T04)", () => {
  it("C-T02: server rejects a client certificate from an untrusted CA", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    // Client cert signed by ca-other — the server trusts only the test CA.
    const cfg = tlsConfig(stub.port, {
      cert: fixture("client-other.crt").toString("utf8"),
      key: fixture("client-other.key").toString("utf8"),
    });
    // TLS 1.3 delivers client-certificate rejection as a post-handshake
    // alert: openSession may resolve on secureConnect and the socket then
    // dies. Either path is a connect-stage failure — never a scan outcome.
    let session;
    try {
      session = await openInstreamSession(cfg);
    } catch (e) {
      expect(e).toBeInstanceOf(ScannerConnectError);
      return;
    }
    await new Promise((r) => setTimeout(r, 200)); // let the alert propagate
    const out = await session.scan({ source: streamOf("x"), sizeBytes: 1 });
    // Dead before the nINSTREAM\n write ⇒ pre-boundary ⇒ refundable (SC0).
    expect(out).toEqual({ kind: "error", errorClass: "INTERNAL", consumesAttempt: false });
    await session.close();
  });

  it("C-T03: wrong trusted CA ⇒ handshake rejected", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const cfg = tlsConfig(stub.port, { ca: fixture("ca-other.crt").toString("utf8") });
    await expect(openInstreamSession(cfg)).rejects.toBeInstanceOf(ScannerConnectError);
  });

  it("C-T03: wrong servername/hostname ⇒ certificate verification fails", async () => {
    stub = await startStubClamd((_t, socket) => clamdReply(socket, "stream: OK"));
    const cfg = tlsConfig(stub.port, { servername: "wrong.example.com" });
    await expect(openInstreamSession(cfg)).rejects.toBeInstanceOf(ScannerConnectError);
  });

  it("C-T04: connect timeout enforced independently of scan timeout", async () => {
    // Plain TCP server that accepts but never completes a TLS handshake.
    const silent = net.createServer((socket) => {
      socket.on("data", () => undefined); // swallow ClientHello, never reply
    });
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    const port = (silent.address() as net.AddressInfo).port;
    try {
      const cfg = tlsConfig(port, { connectTimeoutMs: 300, scanTimeoutMs: 60_000 });
      const started = Date.now();
      await expect(openInstreamSession(cfg)).rejects.toBeInstanceOf(ScannerConnectError);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await new Promise<void>((r) => silent.close(() => r()));
    }
  });

  it("connect to a closed port ⇒ ScannerConnectError (pre-SC1, no attempt)", async () => {
    // Bind then close to find a free port.
    const tmp = net.createServer();
    await new Promise<void>((r) => tmp.listen(0, "127.0.0.1", r));
    const port = (tmp.address() as net.AddressInfo).port;
    await new Promise<void>((r) => tmp.close(() => r()));
    await expect(openInstreamSession(tlsConfig(port))).rejects.toBeInstanceOf(
      ScannerConnectError
    );
  });
});

// TLS server that completes the handshake then destroys immediately —
// simulates the post-claim/pre-command transport-death window (F1).
function tlsServerDestroyAfterHandshake() {
  const server = tls.createServer(
    {
      key: fixture("server.key"),
      cert: fixture("server.crt"),
      ca: fixture("ca.crt"),
      requestCert: true,
      rejectUnauthorized: true,
    },
    // The server 'secureConnection' callback runs after the handshake;
    // the socket's own 'secureConnect' already fired, so destroy on a
    // short delay — the client's handshake still completes first.
    (socket: import("node:tls").TLSSocket) => {
      setTimeout(() => socket.destroy(), 25);
    }
  );
  const portPromise = new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as net.AddressInfo).port);
    });
  });
  return {
    port: portPromise,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
