import express from "express";

import { LIBRARY_LIMITS, UserLibraryError } from "../services/userLibraryService.js";

export function createUserLibraryRouter({ service, librarian = null }) {
  const router = express.Router();
  const fail = (res, error, fallback) =>
    error instanceof UserLibraryError
      ? res.status(error.status).json({ error: error.message, code: error.code })
      : res.status(503).json({ error: fallback, code: "LIBRARY_UNAVAILABLE" });

  router.get("/", async (req, res) => {
    try {
      res.json({ ...(await service.read(req.owner?.memoryOwnerId)), limits: LIBRARY_LIMITS });
    } catch (error) {
      fail(res, error, "Библиотеката не може да се зареди.");
    }
  });
  // The librarian's report on the person's own memories; read only.
  router.get("/review", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!librarian) return res.status(404).json({ error: "Няма библиотекар.", code: "LIBRARIAN_UNAVAILABLE" });
    try {
      res.json(await librarian.review(req.owner?.memoryOwnerId));
    } catch {
      res.status(503).json({ error: "Библиотеката не може да се прегледа.", code: "LIBRARIAN_UNAVAILABLE" });
    }
  });
  router.put("/", async (req, res) => {
    try {
      res.json({ ...(await service.save(req.owner?.memoryOwnerId, req.body || {})), limits: LIBRARY_LIMITS });
    } catch (error) {
      fail(res, error, "Библиотеката не беше записана.");
    }
  });
  return router;
}
