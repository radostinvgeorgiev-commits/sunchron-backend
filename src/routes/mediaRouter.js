import crypto from "node:crypto";
import express from "express";
import { getMediaChannelsService } from "../services/mediaChannelsService.js";

async function getGcsToken() {
  try {
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      { headers: { "Metadata-Flavor": "Google" } },
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.access_token || null;
  } catch {
    return null;
  }
}

export function createMediaRouter({ service = getMediaChannelsService() } = {}) {
  const router = express.Router();

  router.post(
    "/upload",
    express.raw({ type: ["video/mp4", "video/webm", "video/quicktime", "application/octet-stream"], limit: "50mb" }),
    async (req, res) => {
      try {
        const bucket = String(process.env.MEDIA_BUCKET || "novariumai-media-eu").trim();
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!buf.length) return res.status(400).json({ error: "Избери видео файл." });
        const contentType = String(req.headers["content-type"] || "video/mp4").split(";")[0].trim();
        const ext = contentType === "video/webm" ? "webm" : contentType === "video/quicktime" ? "mov" : "mp4";
        const objectName = `videos/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
        const token = await getGcsToken();
        if (!token) return res.status(503).json({ error: "Качването на видеа работи само в облачната среда." });
        const upRes = await fetch(
          `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(objectName)}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType },
            body: buf,
          },
        );
        if (!upRes.ok) return res.status(502).json({ error: "Неуспешно качване в Google Cloud Storage." });
        const mediaUrl = `https://storage.googleapis.com/${bucket}/${objectName}`;
        const rawTitle = String(req.headers["x-video-title"] || "").trim();
        const title = rawTitle ? decodeURIComponent(rawTitle) : "Ново видео";
        const videos = await service.publishUploaded(req.owner, { title, mediaUrl });
        res.status(201).json({ videos, mediaUrl });
      } catch (error) {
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

  router.delete("/:id", async (req, res) => {
    try {
      res.json({ videos: await service.remove(req.owner, req.params.id) });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Грешка." });
    }
  });

  return router;
}
