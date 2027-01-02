import "dotenv/config";
import { createApp } from "./app";
import { env } from "./config/env";
import { startUploadExpirySweeper } from "./modules/attachments/expiry-sweeper";
import { startCleanupDriver } from "./modules/attachments/cleanup-driver";
import { startNotificationRetentionSweeper } from "./modules/notifications/retention-sweeper";
import { startEmailRetentionSweeper } from "./modules/email/retention-sweeper";

const app = createApp();

// Stage 6D.4 — upload-attempt expiry sweep (S10/S5 driver, §9).
startUploadExpirySweeper();
// Stage 6D.5 §8.3 — cleanup driver (S8/S9R dispatch, §8.4 physical plan,
// §8.5 orphan discovery/backfill, §8.7 INFECTED purge).
startCleanupDriver();
// Phase 7A S2d — 90-day notification retention purge.
startNotificationRetentionSweeper();
// Phase 7A S3f — 90-day email delivery/webhook-event/attempt retention purge.
startEmailRetentionSweeper();

app.listen(env.port, () => {
  console.log(`[ResolveX] Server listening on http://localhost:${env.port}`);
});
