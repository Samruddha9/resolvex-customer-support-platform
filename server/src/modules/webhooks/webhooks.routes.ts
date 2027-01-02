/**
 * Phase 7A S3e — provider webhook ingestion routes
 * (frozen contract Rev 3.0 §15.1–§15.2).
 *
 * POST /api/v1/webhooks/resend — mounted BEFORE the global
 * express.json parser with express.raw (bounded 256 KB) so the Svix
 * signature is verified over the exact raw bytes; re-serialization is
 * prohibited (§15.2).
 *
 * Failure contract (no oracle — §15.2):
 *   secret unset            ⇒ 503 WEBHOOK_NOT_CONFIGURED (fail closed)
 *   missing svix headers    ⇒ 400 WEBHOOK_HEADERS_MISSING
 *   bad signature/timestamp ⇒ 401 WEBHOOK_SIGNATURE_INVALID (identical
 *                             for every authentication failure)
 *   malformed JSON post-verify ⇒ 400 WEBHOOK_PAYLOAD_INVALID
 *   oversized body          ⇒ 413 (error-handler mapping)
 *   accepted / duplicate    ⇒ 200 { received: true }
 *
 * No per-IP rate limiter — the signature is the abuse boundary; Svix
 * retries share egress IPs (§15.2 D2).
 */

import { Router, Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error-handler";
import {
  resolveResendWebhookSecret,
  verifySvixSignature,
} from "../../lib/svix-signature";
import {
  persistResendWebhookEvent,
  type ResendWebhookPayload,
} from "./resend-webhook.service";

export const webhooksRouter = Router();

const MAX_BODY_BYTES = 256 * 1024;

webhooksRouter.post(
  "/resend",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // 1. Fail closed when the signing secret is not configured.
      const secret = resolveResendWebhookSecret(
        process.env.RESEND_WEBHOOK_SECRET
      );
      if (!secret) {
        throw new AppError(
          503,
          "WEBHOOK_NOT_CONFIGURED",
          "Webhook endpoint is not configured."
        );
      }

      // 2. Raw body must be present as a Buffer (express.raw mounted
      //    in app.ts). Anything else ⇒ malformed request.
      const rawBody = req.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
        throw new AppError(
          400,
          "WEBHOOK_PAYLOAD_INVALID",
          "Request body must be a non-empty raw payload."
        );
      }
      if (rawBody.length > MAX_BODY_BYTES) {
        throw new AppError(
          413,
          "PAYLOAD_TOO_LARGE",
          "Webhook payload exceeds the size limit."
        );
      }

      // 3. Required Svix headers.
      const id = req.get("svix-id");
      const timestamp = req.get("svix-timestamp");
      const signature = req.get("svix-signature");
      if (!id || !timestamp || !signature) {
        throw new AppError(
          400,
          "WEBHOOK_HEADERS_MISSING",
          "Missing required webhook signature headers."
        );
      }

      // 4. Signature verification — identical 401 for ALL auth failures.
      const verdict = verifySvixSignature(
        { id, timestamp, signature, rawBody },
        secret
      );
      if (!verdict.ok) {
        throw new AppError(
          401,
          "WEBHOOK_SIGNATURE_INVALID",
          "Webhook signature verification failed."
        );
      }

      // 5. JSON parse post-verification — malformed ⇒ 400, nothing
      //    persisted (§15.2).
      let payload: ResendWebhookPayload;
      try {
        const parsed: unknown = JSON.parse(rawBody.toString("utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("not an object");
        }
        payload = parsed as ResendWebhookPayload;
      } catch {
        throw new AppError(
          400,
          "WEBHOOK_PAYLOAD_INVALID",
          "Webhook payload is not valid JSON."
        );
      }
      if (typeof payload.type !== "string" || payload.type === "") {
        throw new AppError(
          400,
          "WEBHOOK_PAYLOAD_INVALID",
          "Webhook payload is missing the event type."
        );
      }

      // 6. Persist + dedup — returns 2xx for accepted AND duplicate
      //    deliveries (provider retries must not be penalized).
      const result = await persistResendWebhookEvent({
        providerEventId: id,
        payload,
      });
      res.status(200).json({ received: true, duplicate: result.duplicate });
    } catch (err) {
      next(err);
    }
  }
);
