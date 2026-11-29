import express from "express";

import { GeminiLiveError } from "../services/geminiLiveService.js";

export function createGeminiLiveRouter({ service }) {
  const router = express.Router();

  router.post("/token", async (req, res) => {
    try {
      const session = await service.createEphemeralToken(req.owner?.memoryOwnerId, {
        displayName: req.owner?.displayName,
      });
      res.set("Cache-Control", "no-store");
      return res.json(session);
    } catch (error) {
      if (error instanceof GeminiLiveError) {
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
