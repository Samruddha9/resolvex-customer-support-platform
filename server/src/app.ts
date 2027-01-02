import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./config/env";
import { healthRouter } from "./modules/health/health.routes";
import { authRouter } from "./modules/authentication/auth.routes";
import { teamRouter } from "./modules/team/team.routes";
import { customersRouter } from "./modules/customers/customers.routes";
import { ticketsRouter } from "./modules/tickets/tickets.routes";
import { portalRouter } from "./modules/portal/portal.routes";
import { publicRouter } from "./modules/public/public.routes";
import { notificationsRouter } from "./modules/notifications/notifications.routes";
import { webhooksRouter } from "./modules/webhooks/webhooks.routes";
import { originCheck } from "./middleware/origin-check";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";

export function createApp() {
  const app = express();

  app.use(cors({ origin: env.clientUrl, credentials: true }));
  // Phase 7A S3e — webhook ingestion requires the RAW body for Svix
  // signature verification; mounted ahead of express.json on its own
  // path only (contract §15.2 — re-serialization prohibited).
  app.use(
    "/api/v1/webhooks",
    express.raw({ limit: "256kb", type: () => true }),
    webhooksRouter
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  app.use(originCheck);

  app.use("/api/v1", healthRouter);
  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/team", teamRouter);
  app.use("/api/v1/customers", customersRouter);
  app.use("/api/v1/tickets", ticketsRouter);
  app.use("/api/v1/portal", portalRouter);
  app.use("/api/v1/public", publicRouter);
  app.use("/api/v1/notifications", notificationsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
