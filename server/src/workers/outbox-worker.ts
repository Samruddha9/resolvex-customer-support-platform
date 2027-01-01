/**
 * Phase 7A S2c — dedicated notification-outbox worker entrypoint.
 *
 * Runs as an independent Node process, separate from the HTTP API:
 *
 *   cd server && npm run worker:outbox        (development, tsx)
 *   node dist/workers/outbox-worker.js        (production build output)
 *
 * Working directory MUST be server/ so dotenv/config resolves .env.
 * Startup fails visibly on invalid outbox worker configuration
 * (positiveIntEnv throws at env load).
 */
import "dotenv/config";
import {
  OutboxWorkerRuntime,
  defaultOutboxAnomalyLogger,
} from "./outbox-runtime";

async function main(): Promise<void> {
  const worker = OutboxWorkerRuntime.create();
  await worker.start();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(
      JSON.stringify({
        event: "outbox_worker_shutdown",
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
      event: "outbox_worker_started",
      workerId: worker.workerId,
      ts: new Date().toISOString(),
    })
  );
}

main().catch((err) => {
  defaultOutboxAnomalyLogger("fatal_startup", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
