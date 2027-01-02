/**
 * Phase 7A S3e — dedicated webhook-event worker entrypoint.
 *
 * Runs as an independent Node process, separate from the HTTP API and
 * the email-delivery worker:
 *
 *   cd server && npm run worker:webhooks      (development, tsx)
 *   node dist/workers/webhook-worker.js       (production build output)
 *
 * Working directory MUST be server/ so dotenv/config resolves .env.
 * Startup fails visibly on invalid configuration — including the
 * fail-closed gate that refuses to run without a valid recipient-hash
 * keyring (contract Rev 3.0 §15.5 step 5).
 */
import "dotenv/config";
import {
  WebhookWorkerRuntime,
  defaultWebhookAnomalyLogger,
  resolveWebhookWorkerDeps,
  resolveWebhookWorkerConfig,
  defaultWebhookIo,
} from "./webhook-runtime";

async function main(): Promise<void> {
  // Fail-closed startup gate — throws before any polling begins when
  // the hash keyring is missing or malformed.
  const deps = resolveWebhookWorkerDeps();
  const config = resolveWebhookWorkerConfig();
  const worker = WebhookWorkerRuntime.create({
    config,
    io: defaultWebhookIo(config.workerId, deps),
  });
  await worker.start();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(
      JSON.stringify({
        event: "webhook_worker_shutdown",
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
      event: "webhook_worker_started",
      workerId: worker.workerId,
      ts: new Date().toISOString(),
    })
  );
}

main().catch((err) => {
  defaultWebhookAnomalyLogger("fatal_startup", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
