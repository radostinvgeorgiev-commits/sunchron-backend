import express from "express";
import { getMediaChannelsService } from "../services/mediaChannelsService.js";

export function createMediaRouter({ service = getMediaChannelsService() } = {}) {
  const router = express.Router();

  router.get("/", async (req, res) => {
    try {
      res.json({ videos: await service.list(req.owner) });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка при зареждане." });
    }
  });

  router.post("/", async (req, res) => {
    try {
      const videos = await service.publish(req.owner, {
        title: req.body?.title,
        videoUrl: req.body?.videoUrl,
      });
      res.status(201).json({ videos });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка при публикуване." });
    }
  });

  router.post("/:id/like", async (req, res) => {
    try {
      res.json({ videos: await service.toggleLike(req.owner, req.params.id) });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка." });
    }
  });

  router.post("/channels/:channelId/subscribe", async (req, res) => {
    try {
      res.json({ videos: await service.toggleSubscribe(req.owner, req.params.channelId) });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка." });
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      res.json({ videos: await service.remove(req.owner, req.params.id) });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка." });
    }
  });

  return router;
}
