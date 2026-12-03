import crypto from "node:crypto";
import express from "express";
import { createMediaStorage, getMediaChannelsService } from "../services/mediaChannelsService.js";

// Upload and delete share one storage client (mediaChannelsService.js): the
// runtime's service identity and the same HTTP client.
export function createMediaRouter({
  service = getMediaChannelsService(),
  storage = service.storage || createMediaStorage(),
} = {}) {
  const router = express.Router();

  router.post(
    "/upload",
    express.raw({ type: ["video/mp4", "video/webm", "video/quicktime", "application/octet-stream"], limit: "50mb" }),
    async (req, res) => {
      let unlisted = "";
      try {
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!buf.length) return res.status(400).json({ error: "Избери видео файл." });
        const contentType = String(req.headers["content-type"] || "video/mp4").split(";")[0].trim();
        const ext = contentType === "video/webm" ? "webm" : contentType === "video/quicktime" ? "mov" : "mp4";
        const objectName = `videos/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
        const rawTitle = String(req.headers["x-video-title"] || "").trim();
        const title = rawTitle ? decodeURIComponent(rawTitle) : "Ново видео";
        // No sign-in or an unreadable list refuses before the file is uploaded.
        await service.assertCanUpload(req.owner);
        const upload = await storage.upload({ objectName, contentType, body: buf });
        if (upload.reason === "no-identity") {
          return res.status(503).json({ error: "Качването на видеа работи само в облачната среда." });
        }
        if (!upload.uploaded) return res.status(502).json({ error: "Неуспешно качване в Google Cloud Storage." });
        unlisted = objectName;
        const videos = await service.publishUploaded(req.owner, { title, mediaUrl: upload.mediaUrl });
        unlisted = "";
        res.status(201).json({ videos, mediaUrl: upload.mediaUrl });
      } catch (error) {
        // A file whose video did not reach the list would stay public with
        // nothing pointing at it.
        if (unlisted) await service.discardUploadedFile(unlisted);
        res.status(error.status || 500).json({ error: error.message || "Грешка при качване." });
      }
    },
  );

  router.post("/live", async (req, res) => {
    try {
      const videos = await service.startLive(req.owner, {
        title: req.body?.title,
        liveRoomId: req.body?.liveRoomId,
      });
      res.status(201).json({ videos });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка при стартиране на живо." });
    }
  });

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

  // Taking a video off the list also deletes its uploaded file
  // (mediaChannelsService.js remove).
  router.delete("/:id", async (req, res) => {
    try {
      res.json({ videos: await service.remove(req.owner, req.params.id) });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка." });
    }
  });

  return router;
}
