/**
 * Stage 6D.5-C — AttachmentScanner facade (contract v0.2 §5.1/§5.4, §9.3,
 * §10.4).
 *
 * Composes the health endpoint client and signature-metadata validator
 * into the single health() observation the future worker consumes, and
 * exposes the connect-before-claim session primitive (C1). health()
 * performs a fresh endpoint + metadata check per invocation — no caching;
 * the 30 s cadence and DEGRADED state machine are Stage D responsibilities.
 */

import { openInstreamSession } from "./clamd-instream";
import { checkScannerHealth } from "./health-client";
import { loadSignatureMetadata } from "./signature-meta";
import { ScannerUnavailableError } from "./types";
import type {
  AttachmentScanner,
  AttachmentScannerSession,
  ScanInput,
  ScanOutcome,
  ScannerHealth,
  ScannerRuntimeConfig,
} from "./types";
import type { HealthCheckResult } from "./health-client";
import type { SignatureMetaResult } from "./signature-meta";

export interface ScannerDeps {
  /** Test-injection seam (contract §10.4 explicit test dependencies). */
  checkHealth?: (opts: {
    url: string;
    token: string;
    expectedIdentity: string;
  }) => Promise<HealthCheckResult>;
  loadMeta?: (
    filePath: string,
    expectedIdentity: string
  ) => Promise<SignatureMetaResult>;
}

export class ClamavScanner implements AttachmentScanner {
  private readonly sessions = new Set<AttachmentScannerSession>();

  constructor(
    private readonly cfg: ScannerRuntimeConfig,
    private readonly deps: ScannerDeps = {}
  ) {}

  /**
   * §9.3 — healthy requires BOTH a valid authenticated health response AND
   * valid signature metadata. Fresh observation per call; never cached.
   */
  async health(): Promise<ScannerHealth> {
    const checkedAt = new Date();
    const checkHealth =
      this.deps.checkHealth ??
      ((o: { url: string; token: string; expectedIdentity: string }) =>
        checkScannerHealth(o));
    const loadMeta =
      this.deps.loadMeta ??
      ((p: string, id: string) => loadSignatureMetadata(p, id));

    const h = await checkHealth({
      url: this.cfg.healthUrl,
      token: this.cfg.healthToken,
      expectedIdentity: this.cfg.scannerId,
    });
    if (!h.ok) {
      return { healthy: false, checkedAt, failureReason: h.failure };
    }
    const m = await loadMeta(this.cfg.signatureMetaFile, this.cfg.scannerId);
    if (!m.ok) {
      return { healthy: false, checkedAt, failureReason: m.failure };
    }
    return {
      healthy: true,
      checkedAt,
      healthTimestamp: h.observation.healthTimestamp,
      scannerIdentity: this.cfg.scannerId,
      signatureVersion: m.meta.signatureVersion,
      signatureUpdatedAt: m.meta.signatureUpdatedAt,
    };
  }

  /** C1 — TLS connect + handshake only; the worker issues SC1 afterwards. */
  async openSession(): Promise<AttachmentScannerSession> {
    const inner = await openInstreamSession(this.cfg);
    const session: AttachmentScannerSession = {
      scan: (input: ScanInput) => inner.scan(input),
      close: async () => {
        this.sessions.delete(session);
        await inner.close();
      },
    };
    this.sessions.add(session);
    return session;
  }

  /** Convenience composition — the worker MUST use openSession() instead. */
  async scan(input: ScanInput): Promise<ScanOutcome> {
    const session = await this.openSession();
    try {
      return await session.scan(input);
    } finally {
      await session.close();
    }
  }

  /** Idempotent — destroys every still-open session. */
  async close(): Promise<void> {
    const open = [...this.sessions];
    this.sessions.clear();
    await Promise.all(open.map((s) => s.close()));
  }
}

/**
 * §10.4 — CLAMAV_ENABLED=false (non-production only). Never produces a
 * scan outcome, never reports healthy; openSession/scan throw so no claim
 * can proceed as if scanning succeeded.
 */
export class DisabledScanner implements AttachmentScanner {
  async health(): Promise<ScannerHealth> {
    return {
      healthy: false,
      checkedAt: new Date(),
      failureReason: "SCANNER_DISABLED",
    };
  }
  async openSession(): Promise<AttachmentScannerSession> {
    throw new ScannerUnavailableError("scanner disabled (CLAMAV_ENABLED=false)");
  }
  async scan(): Promise<never> {
    throw new ScannerUnavailableError("scanner disabled (CLAMAV_ENABLED=false)");
  }
  async close(): Promise<void> {}
}
