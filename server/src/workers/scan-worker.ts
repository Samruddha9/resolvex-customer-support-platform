/**
 * Stage 6D.5-D — dedicated malware-scanning worker entrypoint
 * (contract v0.2 §5).
 *
 * Runs as an independent Node process, separate from the HTTP API:
 *
 *   cd server && npm run worker:scan        (development, tsx)
 *   node dist/workers/scan-worker.js        (production build output)
 *
 * Working directory MUST be server/ so dotenv/config resolves .env.
 * Startup fails visibly on invalid scanner/worker configuration
 * (positiveIntEnv throws at env load; createScannerFromEnv throws on
 * missing/invalid CLAMAV_*).
 */
import "dotenv/config";
import { ScanWorkerRuntime } from "./scan-runtime";
import { defaultAnomalyLogger } from "./scan-runtime";

async function main(): Promise<void> {
  const worker = await ScanWorkerRuntime.create();
  await worker.start();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(
      JSON.stringify({
        event: "scan_worker_shutdown",
        signal,
        workerId: worker.workerId,
        ts: new Date().toISOString(),
      })
    );
    void worker.shutdown().finally(() => process.exit(0));
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  console.error(
    JSON.stringify({
      event: "scan_worker_started",
      workerId: worker.workerId,
      ts: new Date().toISOString(),
    })
  );
}

main().catch((err) => {
  defaultAnomalyLogger("fatal_startup", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
