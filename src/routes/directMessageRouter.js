import crypto from "node:crypto";
import express from "express";
import { getDirectMessageService } from "../services/directMessageService.js";
import { createFirestoreDocumentStore } from "../services/firestoreDocumentStore.js";
import { getPushNotificationService } from "../services/pushNotificationService.js";

const RTC_COLLECTION = "synchron-rtc-signals-v1";

export function createDirectMessageRouter({ service = getDirectMessageService() } = {}) {
  const router = express.Router();

  router.get("/ice-servers", (req, res) => {
    const iceServers = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ];
    const host = String(process.env.TURN_HOST || "").trim();
    const port = String(process.env.TURN_PORT || "3478").trim();
    const secret = String(process.env.TURN_SECRET || "").trim();
    if (host && secret) {
      const expiry = Math.floor(Date.now() / 1000) + 7200;
      const username = `${expiry}:nv`;
      const credential = crypto.createHmac("sha1", secret).update(username).digest("base64");
      iceServers.push({
        urls: [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`],
        username,
        credential,
      });
    }
    res.json({ iceServers });
  });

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

  const pushService = getPushNotificationService();

  router.post("/push-token", async (req, res) => {
    try {
      const result = await pushService.registerToken(req.owner, req.body?.token);
      res.json(result);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно записване." });
    }
  });

  router.post("/", async (req, res) => {
    try {
      const message = await service.sendMessage(req.owner, {
        to: req.body?.to,
        body: req.body?.body,
        attachment: req.body?.attachment || null,
      });
      const isCall = String(message.body || "").includes("nvcall://");
      void pushService.notifyUser(message.to, {
        title: isCall ? `📞 Входящо обаждане от ${message.fromName}` : `💬 ${message.fromName}`,
        body: isCall ? "Натисни, за да приемеш разговора в NovariumAI" : message.body || "📎 Файл/Снимка",
        isCall,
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

  // Firestore-backed WebRTC signaling so multi-instance Cloud Run always connects peers.
  const rtcMem = new Map();
  let rtcStore = null;
  const getRtcStore = () => {
    if (rtcStore) return rtcStore;
    try {
      rtcStore = createFirestoreDocumentStore();
      return rtcStore;
    } catch {
      return null;
    }
  };

  const readRtcRoom = async (roomId) => {
    const store = getRtcStore();
    if (!store) return rtcMem.get(roomId) || { events: [], updatedAt: Date.now() };
    try {
      const row = await store.get(RTC_COLLECTION, roomId);
      const data = row?.data || row;
      if (data && Array.isArray(data.events)) return data;
    } catch {}
    return rtcMem.get(roomId) || { events: [], updatedAt: Date.now() };
  };

  const writeRtcRoom = async (roomId, room) => {
    rtcMem.set(roomId, room);
    const store = getRtcStore();
    if (!store) return;
    try {
      await store.commitOperations([
        { type: "set", collection: RTC_COLLECTION, id: roomId, data: room },
      ]);
    } catch {}
  };

  // Per-room serialized write queue + dedicated offer/answer slots so parallel ICE
  // candidates can NEVER overwrite the WebRTC offer or answer in Firestore.
  const rtcQueues = new Map();
  const withRoomLock = (roomId, fn) => {
    const prev = rtcQueues.get(roomId) || Promise.resolve();
    const next = prev.then(fn, fn);
    rtcQueues.set(roomId, next.catch(() => {}));
    return next;
  };

  router.post("/rtc/:room", async (req, res) => {
    const roomId = String(req.params.room || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    if (!roomId) return res.status(400).json({ error: "Невалидна стая." });
    const sender = String(req.owner?.email || req.owner?.id || "user").toLowerCase();
    const type = String(req.body?.type || "");
    const payload = req.body?.payload ?? null;
    const seq = await withRoomLock(roomId, async () => {
      const room = await readRtcRoom(roomId);
      room.events = Array.isArray(room.events) ? [...room.events] : [];
      const nextSeq = (room.events[room.events.length - 1]?.seq || 0) + 1;
      const ev = { seq: nextSeq, sender, type, payload };
      room.events.push(ev);
      if (type === "offer") room.offerEvent = ev;
      if (type === "answer") room.answerEvent = ev;
      if (room.events.length > 150) room.events = room.events.slice(-150);
      room.updatedAt = Date.now();
      await writeRtcRoom(roomId, room);
      return nextSeq;
    });
    res.json({ ok: true, seq });
  });

  router.get("/rtc/:room", async (req, res) => {
    const roomId = String(req.params.room || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    const since = Number(req.query?.since || 0);
    const me = String(req.owner?.email || req.owner?.id || "user").toLowerCase();
    const room = await readRtcRoom(roomId);
    const list = Array.isArray(room.events) ? [...room.events] : [];
    if (room.offerEvent && !list.some((e) => e.type === "offer")) list.unshift(room.offerEvent);
    if (room.answerEvent && !list.some((e) => e.type === "answer")) list.unshift(room.answerEvent);
    const events = list.filter((e) => e.seq > since && e.sender !== me);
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
