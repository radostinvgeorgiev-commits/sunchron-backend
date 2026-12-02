import express from "express";

import {
  GeminiLiveError,
  DEFAULT_LIVE_MODEL,
} from "../services/geminiLiveService.js";
import {
  publicAiBudgetContext,
  releasePublicAiSpend,
  reservePublicAiLive,
  settlePublicAiSpend,
} from "../services/publicAiBudget.js";
import { ProductError } from "../services/productPlansService.js";
import { logSafeError } from "../utils/safeLogging.js";

export function createGeminiLiveRouter({ service, env = process.env }) {
  const router = express.Router();

  router.post("/token", publicAiBudgetContext, async (req, res) => {
    let reservation;
    try {
      reservation = await reservePublicAiLive(
        "gemini-live",
        env.GEMINI_LIVE_MODEL || DEFAULT_LIVE_MODEL,
      );
      const session = await service.createEphemeralToken(req.owner?.memoryOwnerId, {
        displayName: req.owner?.displayName,
      });
      await settlePublicAiSpend(reservation, {
        provider: "gemini-live",
        model: session.model,
      }).catch((error) => {
        logSafeError("[AI spend] live usage settlement failed", error);
      });
      res.set("Cache-Control", "no-store");
      return res.json(session);
    } catch (error) {
      await releasePublicAiSpend(reservation).catch((releaseError) => {
        logSafeError("[AI spend] live reservation release failed", releaseError);
      });
      if (error instanceof GeminiLiveError || error instanceof ProductError) {
        return res.status(error.status).json({ error: error.message, code: error.code });
      }
      return res.status(503).json({
        error: "Гласовият разговор временно не е достъпен.",
        code: "GEMINI_LIVE_UNAVAILABLE",
      });
    }
  });

  return router;
}
