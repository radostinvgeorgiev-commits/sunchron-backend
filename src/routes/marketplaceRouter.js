import express from "express";
import { getMarketplaceService, MARKET_CATEGORIES } from "../services/marketplaceService.js";

export function createMarketplaceRouter({ service = getMarketplaceService() } = {}) {
  const router = express.Router();

  router.get("/", async (req, res) => {
    try {
      res.json({ items: await service.list(req.owner), categories: MARKET_CATEGORIES });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка при зареждане." });
    }
  });

  router.post("/", async (req, res) => {
    try {
      const items = await service.create(req.owner, {
        title: req.body?.title,
        price: req.body?.price,
        currency: req.body?.currency,
        category: req.body?.category,
        description: req.body?.description,
        imageDataUrl: req.body?.imageDataUrl,
        kind: req.body?.kind,
        city: req.body?.city,
      });
      res.status(201).json({ items, categories: MARKET_CATEGORIES });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка при публикуване." });
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      res.json({ items: await service.remove(req.owner, req.params.id), categories: MARKET_CATEGORIES });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка." });
    }
  });

  return router;
}
