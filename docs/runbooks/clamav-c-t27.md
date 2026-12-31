# ClamAV C-T27 Production Enablement Runbook

Stage 6D.5-E (Contract v0.2 §8). This document records the infrastructure
prerequisites and execution procedure for running the real-ClamAV
integration test **C-T27** (`server/tests/integration/scanner-clamav.test.ts`).

**Status:** requirements and checklist only. Stage E does not deploy
infrastructure and does not claim real ClamAV integration has passed.
C-T27 remains environment-gated and **deferred** until the prerequisites
below are satisfied and executed with captured evidence.

**Production gates preserved:** OI-7 (TLS deployment) and OI-12 (scanner
topology/infrastructure) remain open owner gates. C-T27 passing is
necessary but not sufficient for production scanning enablement.

---

## 1. Prerequisite checklist (all 12 required before execution)

| # | Item | Verification |
|---|------|--------------|
| 1 | ClamAV daemon (`clamd`) deployed with INSTREAM command support enabled | `clamd.conf`: `TCPSocket`/`TCPAddr` listening; `INSTREAM` permitted (default command set); `clamd --version` recorded |
| 2 | Approved TLS transport: clamd TLS terminated at an approved proxy/sidecar, or clamd built with TLS — no plaintext scanner traffic | TLS configuration reviewed and approved; no cleartext path exists |
| 3 | Worker-side client certificate and private key issued for mTLS | Cert/key files readable by the worker process; key permissions restricted |
| 4 | Scanner identity and TLS server-name configured | `CLAMAV_SCANNER_ID`, `CLAMAV_TLS_SERVER_NAME` match the deployed daemon certificate identity (CN/SAN) |
| 5 | Dedicated scanner-host health endpoint deployed | `CLAMAV_HEALTH_URL` is HTTPS-only (enforced by `resolveScannerEnv`); endpoint reachable from worker host |
| 6 | Health endpoint bearer token configured | `CLAMAV_HEALTH_TOKEN` set on both the health service and worker env; token never logged |
| 7 | Signature metadata publication pipeline in place | A trusted publisher writes the signature-metadata JSON consumed by `CLAMAV_SIGNATURE_META_FILE` (fields: `scannerId`, `signatureVersion`, `signatureUpdatedAt`) |
| 8 | Signature freshness within 24 hours | `signatureUpdatedAt` must be a strict UTC timestamp not in the future and no older than 24 h (enforced by `signature-meta.ts`); stale metadata ⇒ scanner reports unhealthy |
| 9 | Freshclam ownership and update procedure defined | Owner assigned; update cadence documented; signature DB updates propagate to the metadata publisher within the 24 h window |
| 10 | Scanner resource and file-size limits configured | `clamd.conf`/`freshclam.conf`: `StreamMaxLength`, `MaxScanSize`, `MaxFileSize` set consistently with product attachment limits (5 GiB default quota context — verify clamd limits cover intended max object size) |
| 11 | Archive scanning configuration approved | Archive expansion limits (`MaxRecursion`, `MaxFiles`, `MaxEmbeddedPE`) reviewed — scanning policy for archives explicitly decided |
| 12 | Real C-T27 execution and evidence capture | Steps in §2 executed; evidence recorded per §3 |

## 2. Execution procedure

1. Deploy/verify clamd per items 1–4 and 10–11 on the scanner host.
2. Deploy/verify the health endpoint per items 5–6.
3. Configure freshclam + metadata publisher per items 7–9; confirm the
   signature-metadata file is fresh (< 24 h) before starting.
4. Set the full environment surface on the worker/API host (see
   `server/.env.example`, Stage 6D.5-C/D sections):

   ```
   CLAMAV_ENABLED=true
   CLAMAV_HOST=...
   CLAMAV_PORT=...
   CLAMAV_TLS_CA_FILE=...
   CLAMAV_TLS_CERT_FILE=...
   CLAMAV_TLS_KEY_FILE=...
   CLAMAV_TLS_SERVER_NAME=...
   CLAMAV_SCANNER_ID=...
   CLAMAV_SCAN_TIMEOUT_MS=120000
   CLAMAV_CONNECT_TIMEOUT_MS=5000
   CLAMAV_HEALTH_URL=https://...
   CLAMAV_HEALTH_TOKEN=...
   CLAMAV_SIGNATURE_META_FILE=...
   RESOLVEX_CLAMAV_IT=1
   ```

   Optional: `CLAMAV_EICAR_FILE` — path to an EICAR test file; defaults to
   the canonical 68-byte EICAR string streamed inline.

5. Run the gated suite from `server/`:

   ```
   npx vitest run tests/integration/scanner-clamav.test.ts
   ```

   Without `RESOLVEX_CLAMAV_IT=1` the suite skips — a skip is **not**
   evidence of real-daemon integration.

## 3. Required evidence before production enablement

Capture and retain:

- `clamd --version` output and `clamd.conf` relevant directives
  (INSTREAM, TLS, size/archive limits).
- Health-endpoint response sample (authenticated) showing valid
  signature metadata.
- Vitest output showing all three C-T27 tests executed (not skipped):
  - `health()` reports a valid authenticated observation
  - EICAR ⇒ `infected` over real mTLS INSTREAM
  - benign payload ⇒ `clean` over real mTLS INSTREAM
- Signature-metadata file content/hash and its `signatureUpdatedAt`.
- Date, operator, and environment identifiers for the run.

## 4. Ongoing operational notes

- **NBO-E1:** worker heartbeat rows accumulate across restarts
  (`scan-${hostname()}-${pid}` identities); no cleanup exists in Stage E.
  Ops hygiene (manual cleanup or future sweeper) is a preserved
  observation, not implemented behavior.
- `GET /api/v1/health/scanner` reports aggregate scanner health derived
  from worker heartbeat metadata (`WORKER_STALE_MS` freshness). It is an
  internal operational probe; responses are aggregate-only by contract.
- The app-clock vs API-clock skew caveat for heartbeat freshness remains
  documented (contract v0.2 §4.4); timestamp conventions were not changed.
