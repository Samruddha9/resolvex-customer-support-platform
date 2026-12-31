import { Router } from "express";
import { evaluateScannerHealth } from "./scanner-health";

export const healthRouter = Router();

healthRouter.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "resolvex-server",
    timestamp: new Date().toISOString(),
  });
});

/**
 * Stage 6D.5-E — scanner subsystem health (contract v0.2 §4.2/§4.7).
 * Aggregate-only; never exposes worker IDs, tenant data or infrastructure
 * details. Intended for internal operational probes / monitoring — not a
 * public tenant-facing surface (documented exposure assumption, §6).
 * Always HTTP 200 with an explicit scannerStatus field; degraded states are
 * carried in the body, never as false healthy or unhandled 500.
 */
healthRouter.get("/health/scanner", async (_req, res) => {
  const report = await evaluateScannerHealth();
  res.json(report);
});
