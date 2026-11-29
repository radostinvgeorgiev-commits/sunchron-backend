import express from "express";
import { getDirectMessageService } from "../services/directMessageService.js";

export function createDirectMessageRouter({ service = getDirectMessageService() } = {}) {
  const router = express.Router();

  router.get("/people", async (req, res) => {
    try {
      const people = await service.listPeople(req.owner, { query: req.query?.q });
      res.json({ people });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно зареждане." });
    }
  });

  router.get("/", async (req, res) => {
    try {
      const threads = await service.listThreads(req.owner);
      res.json({ threads });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно зареждане." });
    }
  });

  router.get("/:peer", async (req, res) => {
    try {
      const messages = await service.listMessages(req.owner, req.params.peer);
      res.json({ messages });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно зареждане." });
    }
  });

  router.post("/", async (req, res) => {
    try {
      const message = await service.sendMessage(req.owner, {
        to: req.body?.to,
        body: req.body?.body,
        attachment: req.body?.attachment || null,
      });
      res.status(201).json({ message });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно изпращане." });
    }
  });

  const translateCache = new Map();

  router.post("/translate", async (req, res) => {
    try {
      const text = String(req.body?.text || "").trim().slice(0, 1000);
      const targetLang = String(req.body?.targetLang || "bg").trim().toLowerCase().slice(0, 12);
      if (!text) return res.json({ translated: "", sameLanguage: true });
      const cacheKey = `${targetLang}::${text}`;
      if (translateCache.has(cacheKey)) {
        return res.json(translateCache.get(cacheKey));
      }
      const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
      if (!apiKey) return res.json({ translated: text, sameLanguage: true });
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: `Translate the following chat message into language code "${targetLang}". If it is already in "${targetLang}", return it unchanged. Reply ONLY with the translated text, nothing else:\n\n${text}`,
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.1, maxOutputTokens: 400 },
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      const translated =
        payload?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || text;
      const result = {
        translated,
        sameLanguage: translated.toLowerCase() === text.toLowerCase(),
      };
      if (translateCache.size > 500) translateCache.clear();
      translateCache.set(cacheKey, result);
      return res.json(result);
    } catch {
      return res.json({ translated: String(req.body?.text || ""), sameLanguage: true });
    }
  });

  // Lightweight in-memory WebRTC signaling for 100% native NovariumAI calls.
  const rtcRooms = new Map();
  const pruneRtc = () => {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [key, room] of rtcRooms.entries()) {
      if (room.updatedAt < cutoff) rtcRooms.delete(key);
    }
  };

  router.post("/rtc/:room", (req, res) => {
    pruneRtc();
    const roomId = String(req.params.room || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    if (!roomId) return res.status(400).json({ error: "Невалидна стая." });
    const sender = String(req.owner?.email || req.owner?.id || "user").toLowerCase();
    const room = rtcRooms.get(roomId) || { events: [], updatedAt: Date.now() };
    room.events.push({
      seq: room.events.length + 1,
      sender,
      type: String(req.body?.type || ""),
      payload: req.body?.payload ?? null,
    });
    if (room.events.length > 200) room.events = room.events.slice(-200);
    room.updatedAt = Date.now();
    rtcRooms.set(roomId, room);
    res.json({ ok: true, seq: room.events[room.events.length - 1].seq });
  });

  router.get("/rtc/:room", (req, res) => {
    const roomId = String(req.params.room || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    const since = Number(req.query?.since || 0);
    const me = String(req.owner?.email || req.owner?.id || "user").toLowerCase();
    const room = rtcRooms.get(roomId);
    const events = room
      ? room.events.filter((e) => e.seq > since && e.sender !== me)
      : [];
    res.json({ events });
  });

  router.post("/:id/react", async (req, res) => {
    try {
      const message = await service.toggleReaction(req.owner, req.params.id, req.body?.emoji);
      res.json({ message });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешна реакция." });
    }
  });

  return router;
}
