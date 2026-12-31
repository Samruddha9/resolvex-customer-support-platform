import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import {
  requireCustomerAuth,
  requireCustomerTicketAccess,
} from "../../middleware/customer-authentication";
import {
  customerExchangeLimiter,
  customerLogoutLimiter,
  customerReplyLimiter,
  attachmentUploadLimiter,
  portalDownloadLimiter,
} from "../../middleware/rate-limit";
import { customerMessageAttachmentParamsSchema } from "../attachments/upload.schemas";
import { ticketAttachmentParamsSchema } from "../attachments/download.schemas";
import * as attachmentController from "../attachments/upload.controller";
import * as downloadController from "../attachments/download.controller";
import {
  customerTicketParamsSchema,
  exchangeCustomerAccessTokenSchema,
  portalMessagesQuerySchema,
  replyBodySchema,
} from "./portal.schemas";
import * as portalController from "./portal.controller";

export const portalRouter = Router();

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

function validateParams(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.params = parseBody(schema, req.params) as Request["params"];
      next();
    } catch (err) {
      next(err);
    }
  };
}

function validateQuery(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.query = parseBody(schema, req.query) as Request["query"];
      next();
    } catch (err) {
      next(err);
    }
  };
}

portalRouter.post(
  "/session/exchange",
  customerExchangeLimiter,
  validate(exchangeCustomerAccessTokenSchema),
  portalController.exchange
);

portalRouter.post(
  "/tickets/:ticketId/logout",
  customerLogoutLimiter,
  validateParams(customerTicketParamsSchema),
  portalController.logout
);

portalRouter.get(
  "/tickets/:ticketId",
  requireCustomerAuth,
  validateParams(customerTicketParamsSchema),
  requireCustomerTicketAccess,
  portalController.getTicket
);

portalRouter.post(
  "/tickets/:ticketId/messages",
  customerReplyLimiter,
  requireCustomerAuth,
  validateParams(customerTicketParamsSchema),
  requireCustomerTicketAccess,
  validate(replyBodySchema),
  portalController.createMessage
);

portalRouter.get(
  "/tickets/:ticketId/messages",
  requireCustomerAuth,
  validateParams(customerTicketParamsSchema),
  requireCustomerTicketAccess,
  validateQuery(portalMessagesQuerySchema),
  portalController.getMessages
);

// Stage 6D.4 — customer attachment upload (contract v0.1 §5.1 R-3).
portalRouter.post(
  "/tickets/:ticketId/messages/:messageId/attachments",
  requireCustomerAuth,
  validateParams(customerMessageAttachmentParamsSchema),
  requireCustomerTicketAccess,
  attachmentUploadLimiter,
  attachmentController.customerMessageUpload
);

// Stage 6D.6 — customer secure downloads (contract v0.7 §5.2).
portalRouter.get(
  "/tickets/:ticketId/attachments",
  requireCustomerAuth,
  validateParams(customerTicketParamsSchema),
  requireCustomerTicketAccess,
  portalDownloadLimiter,
  downloadController.portalListAttachments
);

portalRouter.get(
  "/tickets/:ticketId/attachments/:attachmentId/download",
  requireCustomerAuth,
  validateParams(ticketAttachmentParamsSchema),
  requireCustomerTicketAccess,
  portalDownloadLimiter,
  downloadController.portalDownload
);

portalRouter.get(
  "/tickets/:ticketId/session",
  requireCustomerAuth,
  validateParams(customerTicketParamsSchema),
  requireCustomerTicketAccess,
  portalController.session
);
