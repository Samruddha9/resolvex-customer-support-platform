import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { authLimiter, resetLimiter } from "../../middleware/rate-limit";
import { requireAuth } from "../../middleware/authentication";
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "./auth.schemas";
import * as authController from "./auth.controller";

export const authRouter = Router();

function validate(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.body = parseBody(schema, req.body);
      next();
    } catch (err) {
      next(err);
    }
  };
}

authRouter.post("/register", authLimiter, validate(registerSchema), authController.register);
authRouter.post("/login", authLimiter, validate(loginSchema), authController.login);
authRouter.post("/logout", authController.logout);
authRouter.get("/me", requireAuth, authController.me);
authRouter.post("/forgot-password", authLimiter, validate(forgotPasswordSchema), authController.forgotPassword);
authRouter.post("/reset-password", resetLimiter, validate(resetPasswordSchema), authController.resetPassword);
