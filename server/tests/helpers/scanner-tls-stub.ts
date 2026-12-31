/**
 * Stage 6D.5-C test helpers — deterministic TLS stub clamd and HTTPS
 * health endpoint built on the committed test-only fixtures in
 * tests/fixtures/scanner-tls/ (contract v0.2 §12.3). These are NOT real
 * ClamAV evidence; the env-gated scanner-clamav.test.ts covers that.
 */

import tls from "node:tls";
import https from "node:https";
import type { TLSSocket } from "node:tls";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import type { ScannerTlsConfig } from "../../src/integrations/scanner/types";

export const TLS_FIXTURE_DIR = fileURLToPath(
  new URL("../fixtures/scanner-tls/", import.meta.url)
);

export const fixture = (name: string) =>
  readFileSync(`${TLS_FIXTURE_DIR}${name}`);

export const TEST_IDENTITIES = {
  servername: "clamav.test",
  scannerId: "resolvex-clamav-test",
  healthToken: "test-health-token-0123456789",
} as const;

export function tlsConfig(
  port: number,
  overrides: Partial<ScannerTlsConfig> = {}
): ScannerTlsConfig {
  return {
    host: "127.0.0.1",
    port,
    ca: fixture("ca.crt").toString("utf8"),
    cert: fixture("client.crt").toString("utf8"),
    key: fixture("client.key").toString("utf8"),
    servername: TEST_IDENTITIES.servername,
    connectTimeoutMs: 1_000,
    scanTimeoutMs: 2_000,
    ...overrides,
  };
}

export const streamOf = (data: string | Buffer, sizeBytes?: number) =>
  Readable.from([typeof data === "string" ? Buffer.from(data) : data]);

// ---------------------------------------------------------------------------
// Stub clamd — TLS server requiring the test client certificate, speaking
// just enough INSTREAM to exercise the client.
// ---------------------------------------------------------------------------

export interface StubClamd {
  port: number;
  /** Decrypted application bytes received, per connection order. */
  received: Buffer[];
  connectionCount: number;
  close(): Promise<void>;
}

/**
 * onScan(totalPayloadBytes, socket, rawBytes) is invoked once the full
 * INSTREAM command (nINSTREAM\n + frames + zero terminator) has been
 * received. The handler owns the response.
 */
export type StubScanHandler = (
  totalPayloadBytes: number,
  socket: TLSSocket,
  raw: Buffer
) => void;

export function startStubClamd(
  onScan: StubScanHandler,
  opts?: { requireClientCert?: boolean }
): Promise<StubClamd> {
  const state: StubClamd = {
    port: 0,
    received: [],
    connectionCount: 0,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };

  const server = tls.createServer(
    {
      key: fixture("server.key"),
      cert: fixture("server.crt"),
      ca: fixture("ca.crt"),
      requestCert: opts?.requireClientCert !== false,
      rejectUnauthorized: opts?.requireClientCert !== false,
    },
    (socket) => {
      state.connectionCount += 1;
      const conn: { buf: Buffer; sawCmd: boolean; off: number; total: number } = {
        buf: Buffer.alloc(0),
        sawCmd: false,
        off: 0,
        total: 0,
      };
      socket.on("data", (d: Buffer) => {
        state.received.push(d);
        conn.buf = Buffer.concat([conn.buf, d]);
        parse();
      });
      const parse = () => {
        if (!conn.sawCmd) {
          const nl = conn.buf.indexOf(0x0a);
          if (nl < 0) return;
          const cmd = conn.buf.subarray(0, nl).toString("ascii");
          if (cmd !== "nINSTREAM") {
            socket.destroy();
            return;
          }
          conn.sawCmd = true;
          conn.off = nl + 1;
        }
        for (;;) {
          if (conn.buf.length - conn.off < 4) return;
          const len = conn.buf.readUInt32BE(conn.off);
          if (len === 0) {
            onScan(conn.total, socket, conn.buf);
            return;
          }
          if (conn.buf.length - conn.off - 4 < len) return; // wait for rest
          conn.off += 4;
          conn.total += len;
          conn.off += len;
        }
      };
    }
  );

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      state.port = typeof addr === "object" && addr ? addr.port : 0;
      resolve(state);
    });
  });
}

/** Reply helper: writes `<text>\0` — the nINSTREAM NUL terminator (F5). */
export const clamdReply = (socket: TLSSocket, text: string) => {
  socket.write(`${text}\0`);
};

// ---------------------------------------------------------------------------
// Stub HTTPS health endpoint
// ---------------------------------------------------------------------------

export interface StubHealth {
  port: number;
  url: string;
  requests: { authorization: string | undefined }[];
  close(): Promise<void>;
}

export function startStubHealth(
  handler: (req: { authorization: string | undefined }) => {
    status?: number;
    body?: unknown;
    raw?: string;
    delayMs?: number;
  }
): Promise<StubHealth> {
  const state: StubHealth = {
    port: 0,
    url: "",
    requests: [],
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
  const server = https.createServer(
    {
      key: fixture("server.key"),
      cert: fixture("server.crt"),
    },
    (req, res) => {
      const authorization = req.headers.authorization;
      state.requests.push({ authorization });
      const out = handler({ authorization });
      const respond = () => {
        const status = out.status ?? 200;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(out.raw ?? JSON.stringify(out.body ?? {}));
      };
      if (out.delayMs) setTimeout(respond, out.delayMs);
      else respond();
    }
  );
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      state.port = typeof addr === "object" && addr ? addr.port : 0;
      state.url = `https://127.0.0.1:${state.port}/health`;
      resolve(state);
    });
  });
}

export const validHealthBody = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  status: "ok",
  timestamp: new Date().toISOString(),
  scannerIdentity: TEST_IDENTITIES.scannerId,
  ...overrides,
});
