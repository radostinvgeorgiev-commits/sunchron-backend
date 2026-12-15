import express from "express";

import {
  MAX_JOIN_TOTAL_BYTES,
  VideoJoinError,
  splitClips,
} from "../services/videoJoinService.js";
import { logSafeError } from "../utils/safeLogging.js";

// POST /api/videos/join: the page's clips, one after another in the body, and
// their lengths in X-Video-Lengths; the answer is the one joined MP4 file.
// Joining uses no AI and costs no units.
export function createVideoJoinRouter({ service }) {
  const router = express.Router();
  router.post(
    "/",
    express.raw({ type: ["application/octet-stream", "video/mp4"], limit: MAX_JOIN_TOTAL_BYTES }),
    async (req, res) => {
      try {
        const clips = splitClips(req.body, req.get("X-Video-Lengths"));
        const result = await service.join(clips);
        res.set({
          "Content-Type": result.mimeType,
          "Content-Length": String(result.video.length),
          "Cache-Control": "no-store",
          "X-Video-Clips": String(result.clips),
          "X-Video-Duration-Seconds": String(Math.round(result.durationSeconds || 0)),
          "X-Video-Reencoded": result.reencoded ? "1" : "0",
        });
        return res.send(result.video);
      } catch (error) {
        if (error instanceof VideoJoinError) {
          return res.status(error.status).json({ error: error.message, code: error.code });
        }
        logSafeError("[Video join]", error);
        return res.status(503).json({ error: "Видеата не се слепиха. Опитай пак.", code: "VIDEO_JOIN_FAILED" });
      }
    },
  );
  // A body over the limit.
  router.use((error, _req, res, next) => {
    if (error?.type === "entity.too.large") {
      return res.status(413).json({ error: "Видеата са твърде големи за слепване наведнъж.", code: "VIDEO_JOIN_TOO_LARGE" });
    }
    return next(error);
  });
  return router;
}
