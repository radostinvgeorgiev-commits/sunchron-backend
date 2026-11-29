import express from "express";

import { DailyQuizError } from "../services/dailyQuizService.js";

export function createDailyQuizRouter({ service }) {
  const router = express.Router();
  const handle = (res, work) =>
    Promise.resolve()
      .then(work)
      .catch((error) =>
        error instanceof DailyQuizError
          ? res.status(error.status).json({ error: error.message, code: error.code })
          : res.status(503).json({ error: "Викторината временно не е достъпна.", code: "QUIZ_UNAVAILABLE" }),
      );

  router.get("/today", (req, res) =>
    handle(res, async () => res.json(await service.getToday(req.owner?.memoryOwnerId))),
  );
  router.post("/submit", (req, res) =>
    handle(res, async () =>
      res.json(await service.submitToday(req.owner?.memoryOwnerId, req.body?.answers || {})),
    ),
  );

  return router;
}
