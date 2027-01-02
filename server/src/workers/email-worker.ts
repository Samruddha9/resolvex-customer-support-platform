/**
 * Phase 7A S3b — dedicated email-delivery worker entrypoint.
 *
 * Runs as an independent Node process, separate from the HTTP API:
 *
 *   cd server && npm run worker:email        (development, tsx)
 *   node dist/workers/email-worker.js        (production build output)
 *
 * Working directory MUST be server/ so dotenv/config resolves .env.
 * Startup fails visibly on invalid configuration — including the
 * fail-closed gate that refuses to run while email is disabled (S3a
 * audit O2): DisabledEmailProvider must never receive deliveries.
 */
import "dotenv/config";
import {
  EmailWorkerRuntime,
  defaultEmailAnomalyLogger,
  resolveEmailWorkerDeps,
  resolveEmailWorkerConfig,
  defaultEmailIo,
} from "./email-runtime";

async function main(): Promise<void> {
  // Fail-closed startup gate — throws before any polling begins when
  // the provider is disabled or keyrings are missing/malformed.
  const deps = resolveEmailWorkerDeps();
  const config = resolveEmailWorkerConfig();
  const worker = EmailWorkerRuntime.create({
    config,
    io: defaultEmailIo(config.workerId, deps),
  });
  await worker.start();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(
      JSON.stringify({
        event: "email_worker_shutdown",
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
      event: "email_worker_started",
      workerId: worker.workerId,
      provider: deps.provider.name,
      ts: new Date().toISOString(),
    })
  );
}

main().catch((err) => {
  defaultEmailAnomalyLogger("fatal_startup", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
