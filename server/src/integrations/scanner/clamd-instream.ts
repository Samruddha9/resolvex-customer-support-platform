/**
 * Stage 6D.5-C — clamd INSTREAM transport over mandatory mutual TLS
 * (contract v0.2 §5.1, §6.2/F1, §7.1–7.7, C1/C6/C7/C8, OI-7).
 *
 * - TLS TCP only. No plaintext path, no downgrade, rejectUnauthorized
 *   always true, default Node hostname verification, mandatory client cert.
 * - One connection per session; a session carries exactly one scan.
 * - F1 attempt boundary: the scan is refundable (consumesAttempt=false ⇒
 *   worker invokes SC0) ONLY until the complete `nINSTREAM\n` command line
 *   has been written to the transport. Once that write completes, every
 *   subsequent failure consumes the attempt (D19/§6.7 — SC0 is never used
 *   after command acceptance or scan-byte exchange).
 * - INSTREAM wire format: `nINSTREAM\n`, then [u32BE length][bytes] chunks
 *   (≤64 KiB payload each), then [u32BE 0]. nINSTREAM replies are
 *   NUL-terminated (F5).
 * - Bounded everywhere: ≤10 MiB input (C4), ≤64 KiB chunks, ≤4 KiB
 *   response buffer, 5 s connect+handshake, 120 s overall scan deadline.
 */

import { connect as tlsConnect } from "node:tls";
import type { TLSSocket } from "node:tls";
import type { Readable } from "node:stream";
import {
  INSTREAM_CHUNK_BYTES,
  MAX_SCAN_BYTES,
  MAX_SCAN_RESPONSE_BYTES,
  ScannerConnectError,
} from "./types";
import type {
  AttachmentScannerSession,
  ScanErrorClass,
  ScanInput,
  ScanOutcome,
  ScannerTlsConfig,
} from "./types";

const INSTREAM_COMMAND = "nINSTREAM\n";
const INSTREAM_TERMINATOR = Buffer.alloc(4); // u32BE 0

class SocketClosedError extends Error {
  constructor() {
    super("socket closed");
    this.name = "SocketClosedError";
  }
}

/** Internal signal: response exceeded the 4 KiB bound ⇒ MALFORMED_RESULT. */
class ResponseOversizeError extends Error {
  constructor() {
    super("scanner response exceeded bound");
    this.name = "ResponseOversizeError";
  }
}

/** Internal signal: streamed byte count disagrees with sizeBytes. */
class ByteCountMismatchError extends Error {
  constructor() {
    super("streamed byte count ≠ sizeBytes");
    this.name = "ByteCountMismatchError";
  }
}

const err = (errorClass: ScanErrorClass, consumesAttempt: boolean): ScanOutcome => ({
  kind: "error",
  errorClass,
  consumesAttempt,
});

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

class InstreamSession implements AttachmentScannerSession {
  private closed = false;
  private scanUsed = false;

  constructor(
    private readonly socket: TLSSocket,
    private readonly scanTimeoutMs: number
  ) {
    // A permanent error listener prevents unhandled 'error' crashes while
    // the session sits idle between openSession() and scan() (the SC1
    // window). Per-operation listeners still observe every event.
    this.socket.on("error", () => undefined);
  }

  /** Write all bytes, awaiting drain under backpressure. */
  private async writeAll(data: Buffer): Promise<void> {
    const socket = this.socket;
    if (socket.destroyed || socket.closed) throw new SocketClosedError();
    if (socket.write(data)) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        socket.off("drain", onDrain);
        socket.off("close", onClose);
        socket.off("error", onError);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        reject(new SocketClosedError());
      };
      const onError = (e: Error) => {
        cleanup();
        reject(e);
      };
      socket.once("drain", onDrain);
      socket.once("close", onClose);
      socket.once("error", onError);
      // 'close' may have fired between write() and listener attach.
      if (socket.destroyed || socket.closed) onClose();
    });
  }

  /** One INSTREAM frame: [u32BE payload length][payload]. */
  private async writeFrame(payload: Buffer): Promise<void> {
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32BE(payload.length, 0);
    await this.writeAll(Buffer.concat([header, payload]));
  }

  /**
   * Read the NUL-terminated clamd response, bounded at 4 KiB. Rejects on
   * transport close/error or oversize.
   */
  private readResponse(): Promise<Buffer> {
    const socket = this.socket;
    return new Promise<Buffer>((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const cleanup = () => {
        socket.off("data", onData);
        socket.off("close", onClose);
        socket.off("error", onError);
      };
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        const nul = buf.indexOf(0);
        if (nul >= 0) {
          cleanup();
          resolve(buf.subarray(0, nul));
          return;
        }
        if (buf.length > MAX_SCAN_RESPONSE_BYTES) {
          cleanup();
          reject(new ResponseOversizeError());
        }
      };
      const onClose = () => {
        cleanup();
        reject(new SocketClosedError());
      };
      const onError = (e: Error) => {
        cleanup();
        reject(e);
      };
      socket.on("data", onData);
      socket.once("close", onClose);
      socket.once("error", onError);
      // 'close' may have fired before the listeners attached.
      if (socket.destroyed || socket.closed) onClose();
    });
  }

  /**
   * §5.2/§6.2 — map a complete response buffer to a ScanOutcome.
   * Fail-closed: only explicit `stream: OK` yields clean; signature names
   * are validated transiently and discarded (never persisted/logged).
   */
  private classifyResponse(response: Buffer): ScanOutcome {
    const text = response.toString("utf8").trim();
    if (/^stream:\s+OK$/i.test(text)) return { kind: "clean" };
    const found = /^stream:\s+(.+?)\s+FOUND$/i.exec(text);
    if (found && found[1]!.trim().length > 0) return { kind: "infected" };
    // Recognized ClamAV stream-size rejection (e.g. "INSTREAM size limit
    // exceeded. ERROR").
    if (/size limit exceeded/i.test(text) && /\bERROR\b\.?$/i.test(text)) {
      return err("SIZE_REJECTED", true);
    }
    return err("MALFORMED_RESULT", true);
  }

  async scan(input: ScanInput): Promise<ScanOutcome> {
    // Single-use session; a second scan or a closed session is a caller
    // error — nothing was transmitted, so the attempt stays refundable.
    if (this.closed || this.scanUsed) return err("INTERNAL", false);
    this.scanUsed = true;

    const { source, sizeBytes } = input;

    // §7.5 — size bound enforced BEFORE any bytes are transmitted.
    // Oversize is a scanner-class rejection (consumes the attempt, §7.5);
    // invalid metadata is an internal fault detected pre-command (SC0-
    // eligible, never silently coerced).
    if (!Number.isInteger(sizeBytes) || sizeBytes < 0 || !Number.isFinite(sizeBytes)) {
      return err("INTERNAL", false);
    }
    if (sizeBytes > MAX_SCAN_BYTES) {
      return err("SIZE_REJECTED", true);
    }

    // §7.6 — overall deadline covering command write, streaming,
    // terminator and response. Not an idle timeout.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      this.socket.destroy();
    }, this.scanTimeoutMs);

    try {
      // -- F1 boundary: the complete `nINSTREAM\n` command line. ----------
      try {
        await this.writeAll(Buffer.from(INSTREAM_COMMAND, "ascii"));
      } catch {
        // Command line never fully reached the transport ⇒ pre-acceptance.
        // (A timeout that already fired is still a scan timeout — §7.6.)
        return timedOut ? err("SCAN_TIMEOUT", true) : err("INTERNAL", false);
      }
      // -- Boundary passed: every later failure consumes the attempt (D19).

      // -- Chunked INSTREAM payload with byte-count verification (§7.4). --
      try {
        let pending = Buffer.alloc(0);
        let total = 0;
        const emit = async (payload: Buffer): Promise<void> => {
          await this.writeFrame(payload);
          total += payload.length;
          if (total > sizeBytes) throw new ByteCountMismatchError();
        };
        for await (const chunk of source) {
          pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk]);
          while (pending.length >= INSTREAM_CHUNK_BYTES) {
            await emit(pending.subarray(0, INSTREAM_CHUNK_BYTES));
            pending = pending.subarray(INSTREAM_CHUNK_BYTES);
          }
        }
        if (pending.length > 0) await emit(pending);
        if (total !== sizeBytes) throw new ByteCountMismatchError();
      } catch (streamErr) {
        if (timedOut) return err("SCAN_TIMEOUT", true);
        if (streamErr instanceof ByteCountMismatchError) {
          return err("INTERNAL", true);
        }
        // Source-stream fault vs transport fault.
        const srcErr = (source as Readable & { errored?: Error | null }).errored;
        return srcErr ? err("INTERNAL", true) : err("PROTOCOL_ERROR", true);
      }

      // -- Terminator + response (§7.4/§7.7). ------------------------------
      try {
        await this.writeAll(INSTREAM_TERMINATOR);
        const response = await this.readResponse();
        return this.classifyResponse(response);
      } catch (respErr) {
        if (timedOut) return err("SCAN_TIMEOUT", true);
        if (respErr instanceof ResponseOversizeError) {
          return err("MALFORMED_RESULT", true);
        }
        return err("PROTOCOL_ERROR", true);
      }
    } finally {
      clearTimeout(timer);
      this.closed = true;
      this.socket.destroy();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
  }
}

// ---------------------------------------------------------------------------
// openSession — TLS connect + handshake (C1/C6/C7, §7.3)
// ---------------------------------------------------------------------------

/**
 * Establish the mutual-TLS connection. Resolves only after the TLS
 * handshake completes ('secureConnect'); sends no INSTREAM data. Rejects
 * with ScannerConnectError on TCP/TLS/handshake failure or timeout —
 * always before SC1, so no attempt is ever consumed.
 */
export function openInstreamSession(
  cfg: ScannerTlsConfig
): Promise<AttachmentScannerSession> {
  return new Promise<AttachmentScannerSession>((resolve, reject) => {
    const socket = tlsConnect({
      host: cfg.host,
      port: cfg.port,
      ca: cfg.ca,
      cert: cfg.cert,
      key: cfg.key,
      servername: cfg.servername,
      rejectUnauthorized: true,
    });

    let settled = false;
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(
        e instanceof ScannerConnectError
          ? e
          : new ScannerConnectError(
              `scanner connect failed: ${e instanceof Error ? e.message : String(e)}`,
              { cause: e }
            )
      );
    };

    // §7.3 — 5 s covers TCP connect AND TLS handshake (inactivity timeout).
    socket.setTimeout(cfg.connectTimeoutMs);
    socket.once("timeout", () =>
      fail(new ScannerConnectError("scanner connect/handshake timeout"))
    );
    socket.once("secureConnect", () => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0); // per-scan deadline takes over from here
      resolve(new InstreamSession(socket, cfg.scanTimeoutMs));
    });
    socket.once("error", fail);
    socket.once("close", () =>
      fail(new ScannerConnectError("connection closed during handshake"))
    );
  });
}
