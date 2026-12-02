import express from "express";

import {
  getProspectiveReminderService,
  ProspectiveReminderError,
} from "../services/prospectiveReminderService.js";
import { logSafeError } from "../utils/safeLogging.js";

function sendError(res, error) {
  if (error instanceof ProspectiveReminderError) {
    return res
      .status(error.status)
      .json({ error: error.message, code: error.code });
  }
  logSafeError("[Reminders] Unexpected failure", error);
  return res.status(503).json({
    error: "Устойчивите напомняния временно не са достъпни.",
    code: "REMINDERS_UNAVAILABLE",
  });
}

export function createProspectiveRemindersRouter({
  service = getProspectiveReminderService(),
} = {}) {
  const router = express.Router();

  router.get("/", async (req, res) => {
    try {
      return res.json({ items: await service.list(req.owner?.memoryOwnerId) });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/", async (req, res) => {
    try {
      const item = await service.create(req.owner?.memoryOwnerId, {
        title: req.body?.title,
        dueAt: req.body?.dueAt,
        idempotencyKey: req.body?.idempotencyKey,
      });
      return res.status(201).json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/:reminderId/delivered", async (req, res) => {
    try {
      const item = await service.markDelivered(
        req.owner?.memoryOwnerId,
        req.params.reminderId,
      );
      return res.json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  return router;
}

export default createProspectiveRemindersRouter();
