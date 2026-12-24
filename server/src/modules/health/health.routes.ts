import { Router } from "express";

export const healthRouter = Router();

healthRouter.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "resolvex-server",
    timestamp: new Date().toISOString(),
  });
});
