import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { requireAuth } from "../../middleware/authentication";
import { requireMembership, requireRole } from "../../middleware/authorization";
import {
  accessLinkLimiter,
  attachmentUploadLimiter,
  staffDownloadLimiter,
  ticketLimiter,
} from "../../middleware/rate-limit";
import { ticketAttachmentParamsSchema } from "../attachments/download.schemas";
import * as downloadController from "../attachments/download.controller";
import {
  staffMessageAttachmentParamsSchema,
  staffNoteAttachmentParamsSchema,
} from "../attachments/upload.schemas";
import * as attachmentController from "../attachments/upload.controller";
import {
  accessLinkRevokeParamsSchema,
  accessLinkTicketParamsSchema,
} from "../access-links/access-links.schemas";
import {
  portalMessagesQuerySchema as staffTicketMessagesQuerySchema,
  replyBodySchema,
} from "../portal/portal.schemas";
import {
  createTicketNoteSchema,
  createTicketSchema,
  listTicketsQuerySchema,
  ticketAssignmentSchema,
  ticketParamsSchema,
  ticketPriorityUpdateSchema,
  ticketStatusUpdateSchema,
  updateTicketSchema,
} from "./tickets.schemas";
import * as ticketController from "./tickets.controller";

export const ticketsRouter = Router();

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

const readGuard = [requireAuth, requireMembership, requireRole("OWNER", "AGENT")] as const;
const mutationGuards = [ticketLimiter, ...readGuard] as const;
const accessLinkMutationGuards = [accessLinkLimiter, ...readGuard] as const;

ticketsRouter.get(
  "/",
  ...readGuard,
  validateQuery(listTicketsQuerySchema),
  ticketController.list
);

ticketsRouter.post(
  "/",
  ...mutationGuards,
  validate(createTicketSchema),
  ticketController.create
);

ticketsRouter.get(
  "/:ticketId",
  ...readGuard,
  validateParams(ticketParamsSchema),
  ticketController.getById
);

ticketsRouter.patch(
  "/:ticketId",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(updateTicketSchema),
  ticketController.update
);

ticketsRouter.post(
  "/:ticketId/status",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(ticketStatusUpdateSchema),
  ticketController.updateStatus
);

ticketsRouter.post(
  "/:ticketId/priority",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(ticketPriorityUpdateSchema),
  ticketController.updatePriority
);

ticketsRouter.post(
  "/:ticketId/assignment",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(ticketAssignmentSchema),
  ticketController.assign
);

ticketsRouter.post(
  "/:ticketId/notes",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(createTicketNoteSchema),
  ticketController.addNote
);

ticketsRouter.get(
  "/:ticketId/messages",
  ...readGuard,
  validateParams(ticketParamsSchema),
  validateQuery(staffTicketMessagesQuerySchema),
  ticketController.listMessages
);

ticketsRouter.post(
  "/:ticketId/messages",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(replyBodySchema),
  ticketController.createMessage
);

// Stage 6D.4 — attachment upload endpoints (contract v0.1 §5.1 R-1/R-2).
// mutationGuards supplies the ticketLimiter-class protection the contract
// requires; attachmentUploadLimiter (actor+IP keying, §5.4/OI-16) runs
// after auth so req.user/req.membership are populated.
ticketsRouter.post(
  "/:ticketId/messages/:messageId/attachments",
  ...mutationGuards,
  attachmentUploadLimiter,
  validateParams(staffMessageAttachmentParamsSchema),
  attachmentController.staffMessageUpload
);

ticketsRouter.post(
  "/:ticketId/notes/:noteId/attachments",
  ...mutationGuards,
  attachmentUploadLimiter,
  validateParams(staffNoteAttachmentParamsSchema),
  attachmentController.staffNoteUpload
);

// Stage 6D.6 — secure downloads (contract v0.7 §5.1). Download/metadata
// limiters run AFTER auth guards for actor+IP keying; DELETE keeps the
// existing mutationGuards order (limiter precedes auth).
ticketsRouter.get(
  "/:ticketId/attachments",
  ...readGuard,
  staffDownloadLimiter,
  validateParams(ticketParamsSchema),
  downloadController.staffListAttachments
);

ticketsRouter.get(
  "/:ticketId/attachments/:attachmentId/download",
  ...readGuard,
  staffDownloadLimiter,
  validateParams(ticketAttachmentParamsSchema),
  downloadController.staffDownload
);

ticketsRouter.delete(
  "/:ticketId/attachments/:attachmentId",
  ...mutationGuards,
  validateParams(ticketAttachmentParamsSchema),
  downloadController.staffDeleteAttachment
);

ticketsRouter.get(
  "/:ticketId/access-links",
  ...readGuard,
  validateParams(accessLinkTicketParamsSchema),
  ticketController.listAccessLinks
);

ticketsRouter.post(
  "/:ticketId/access-links",
  ...accessLinkMutationGuards,
  validateParams(accessLinkTicketParamsSchema),
  ticketController.issueAccessLink
);

ticketsRouter.post(
  "/:ticketId/access-links/reissue",
  ...accessLinkMutationGuards,
  validateParams(accessLinkTicketParamsSchema),
  ticketController.reissueAccessLink
);

ticketsRouter.post(
  "/:ticketId/access-links/:linkId/revoke",
  ...accessLinkMutationGuards,
  validateParams(accessLinkRevokeParamsSchema),
  ticketController.revokeAccessLink
);
