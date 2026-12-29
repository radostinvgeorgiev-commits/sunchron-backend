import express from "express";

import { ProductError } from "../services/productPlansService.js";
import { publicAiBudgetContext } from "../services/publicAiBudget.js";
import { VideoGenerationError } from "../services/videoGenerationService.js";
import { logSafeError } from "../utils/safeLogging.js";

// The finished clip goes back as the MP4 file itself, not as text, so the
// page can play and save it without a big base64 copy.
// Owner's decision 2026-11-27: open to every account, 100 units a video
// (the owner tried them first).
export const VIDEOS_FOR_MEMBERS = true;

export function createVideoGenerationRouter({ service, forMembers = VIDEOS_FOR_MEMBERS }) {
  const router = express.Router();
  router.post("/", publicAiBudgetContext, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!forMembers && req.owner?.role !== "owner") {
      return res.status(403).json({ error: "Видеата скоро ще са достъпни за всички.", code: "VIDEO_NOT_YET_OPEN" });
    }
    try {
      const result = await service.generate(req.body?.prompt, {
        aspectRatio: req.body?.aspectRatio,
        durationSeconds: req.body?.durationSeconds,
        narration: typeof req.body?.narration === "string" ? req.body.narration : undefined,
        sound: req.body?.sound === false ? false : undefined,
      });
      res.set({
        "Content-Type": result.mimeType,
        "Content-Length": String(result.video.length),
        "Cache-Control": "no-store",
        "X-Video-Aspect-Ratio": result.aspectRatio,
        "X-Video-Duration-Seconds": String(result.durationSeconds || 8),
        "X-Video-Sound": result.narration ? (result.music ? "voice+music" : "voice") : "none",
      });
      return res.send(result.video);
    } catch (error) {
      if (error instanceof VideoGenerationError || error instanceof ProductError) {
        return res.status(error.status).json({ error: error.message, code: error.code,
          ...(error instanceof VideoGenerationError && error.outcome ? {
            outcome: error.outcome,
            ...(error.provider ? { provider: error.provider } : {}),
            ...(error.operationReference ? { operationReference: error.operationReference } : {}),
            ...(typeof error.refundConfirmed === "boolean" ? {
              refundConfirmed: error.refundConfirmed, reservationRequired: req.owner?.role !== "owner",
            } : {}),
          } : {}),
        });
      }
      logSafeError("[Video generation]", error);
      return res.status(503).json({ error: "Крайният резултат от видеото не е потвърден. Не повтаряй опита, преди да бъде проверен. Връщането на единиците не е потвърдено.", code: "VIDEO_OUTCOME_UNCERTAIN", outcome: "unknown" });
    }
  });
  return router;
}
