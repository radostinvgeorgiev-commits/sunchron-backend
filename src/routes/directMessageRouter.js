import crypto from "node:crypto";
import express from "express";
import { getDirectMessageService, userHandleFor } from "../services/directMessageService.js";
import { createFirestoreDocumentStore } from "../services/firestoreDocumentStore.js";
import { getPushNotificationService } from "../services/pushNotificationService.js";
import {
  publicAiBudgetContext,
  releasePublicAiSpend,
  reservePublicAiCall,
  settlePublicAiSpend,
} from "../services/publicAiBudget.js";
import { ProductError } from "../services/productPlansService.js";
import { logSafeError } from "../utils/safeLogging.js";

import { DEFAULT_GEMINI_CHAT_MODEL } from "../services/novariumService.js";

const RTC_COLLECTION = "synchron-rtc-signals-v1";

export function createDirectMessageRouter({
  service = getDirectMessageService(),
  rtcStore,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) {
  const router = express.Router();

  router.get("/ice-servers", (req, res) => {
    const iceServers = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ];
    const host = String(env.TURN_HOST || "").trim();
    const port = String(env.TURN_PORT || "3478").trim();
    const secret = String(env.TURN_SECRET || "").trim();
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

  router.post("/translate", publicAiBudgetContext, async (req, res) => {
    let reservation;
    try {
      const text = String(req.body?.text || "").trim().slice(0, 1000);
      const requestedLang = String(req.body?.targetLang || "bg").trim().toLowerCase();
      const targetLang = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/u.test(requestedLang) ? requestedLang : "bg";
      if (!text) return res.json({ translated: "", sameLanguage: true });
      const cacheKey = `${targetLang}::${text}`;
      if (translateCache.has(cacheKey)) {
        return res.json(translateCache.get(cacheKey));
      }
      const apiKey = String(env.GEMINI_API_KEY || "").trim();
      if (!apiKey) return res.json({ translated: text, sameLanguage: true, unavailable: true });
      const model = env.GEMINI_MODEL || DEFAULT_GEMINI_CHAT_MODEL;
      reservation = await reservePublicAiCall(
        [{ role: "user", content: text }],
        "gemini",
        model,
        undefined,
        { maxOutputTokens: 400 },
      );
      let response;
      try {
        response = await fetchImpl(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            signal: AbortSignal.timeout(10_000),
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
      } catch (error) {
        await releasePublicAiSpend(reservation).catch((releaseError) => {
          logSafeError("[AI spend] translation reservation release failed", releaseError);
        });
        throw error;
      }
      const payload = await response.json().catch(() => ({}));
      const translated = payload?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!response.ok || !translated) {
        await releasePublicAiSpend(reservation).catch((releaseError) => {
          logSafeError("[AI spend] translation reservation release failed", releaseError);
        });
        return res.json({ translated: text, sameLanguage: true, unavailable: true });
      }
      await settlePublicAiSpend(reservation, {
        provider: "gemini",
        model,
        inputTokens: payload?.usageMetadata?.promptTokenCount,
        outputTokens: payload?.usageMetadata?.candidatesTokenCount,
      }).catch((error) => {
        logSafeError("[AI spend] translation usage settlement failed", error);
      });
      const result = {
        translated,
        sameLanguage: translated.toLowerCase() === text.toLowerCase(),
      };
      if (translateCache.size > 500) translateCache.clear();
      translateCache.set(cacheKey, result);
      return res.json(result);
    } catch (error) {
      await releasePublicAiSpend(reservation).catch((releaseError) => {
        logSafeError("[AI spend] translation reservation release failed", releaseError);
      });
      if (error instanceof ProductError) {
        return res
          .status(error.status)
          .json({ error: error.message, code: error.code });
      }
      return res.json({ translated: String(req.body?.text || "").slice(0, 1000), sameLanguage: true, unavailable: true });
    }
  });

  // Firestore preconditions serialize signals even when Cloud Run serves the
  // two participants on different instances.
  const getRtcStore = () => (rtcStore ||= createFirestoreDocumentStore({ env }));
  const roomLifetime = 4 * 60 * 60 * 1000;
  const callError = (res, status, error) => res.status(status).json({ error });
  const callIdentity = (owner) => userHandleFor(owner?.email || owner?.memoryOwnerId || owner?.id);
  const allowedInRoom = (room, me) => !room?.participants || room.participants.includes(me);
  const isBoundRoom = (roomId) => roomId.startsWith("nv2_");
  const validRoom = (roomId) => /^[a-zA-Z0-9_-]{1,48}$/u.test(roomId);

  router.post("/rtc/:room", async (req, res) => {
    const roomId = req.params.room;
    const me = callIdentity(req.owner);
    const { type, peer, eventId } = req.body || {};
    const payload = req.body?.payload ?? null;
    const validPayload = type === "caption"
      ? typeof payload === "string" && payload.length > 0 && payload.length <= 1000
      : payload && typeof payload === "object" && !Array.isArray(payload);
    if (!me) return callError(res, 401, "Нужен е вход в профила.");
    if (!validRoom(roomId) || !["offer", "answer", "ice", "hangup", "caption"].includes(type) ||
        !validPayload || JSON.stringify(payload).length > 20_000) {
      return callError(res, 400, "Невалиден сигнал за обаждане.");
    }
    const retryId = typeof eventId === "string" && /^[a-z0-9-]{1,48}$/iu.test(eventId) ? eventId : null;
    const store = getRtcStore();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const record = await store.get(RTC_COLLECTION, roomId, { includeMetadata: true });
        const room = record?.data;
        const currentAt = now();
        if (!allowedInRoom(room, me) || (!room && isBoundRoom(roomId) && type !== "offer")) {
          return callError(res, 404, "Обаждането не е намерено.");
        }
        const currentEvents = room?.events || [];
        const duplicate = retryId && currentEvents.find((event) => event.sender === me && event.id === retryId);
        if (duplicate) return res.json({ ok: true, seq: duplicate.seq });
        if (room && (room.ended || currentAt - room.updatedAt > roomLifetime)) {
          return callError(res, 410, "Разговорът приключи.");
        }

        const participants = room?.participants ?? (
          isBoundRoom(roomId) && typeof peer === "string" && /^u_[a-f0-9]{12}$/u.test(peer) && peer !== me
            ? [me, peer] : null
        );
        if (isBoundRoom(roomId) && !participants) {
          return callError(res, 400, "Избери човек за обаждането.");
        }
        if (type === "caption" && !participants) return callError(res, 400, "Обаждането не поддържа субтитри.");

        const seq = (room?.seq || currentEvents.at(-1)?.seq || 0) + 1;
        const event = { seq, sender: me, type, payload, id: retryId };
        const events = type === "hangup"
          ? [...currentEvents.filter((item) => item.type !== "caption"), event].slice(-150)
          : [...currentEvents, event].slice(-150);
        const data = {
          events, seq, participants, updatedAt: currentAt, ended: type === "hangup",
          offerEvent: type === "offer" ? event : room?.offerEvent || null,
          answerEvent: type === "answer" ? event : room?.answerEvent || null,
        };
        await store.set(RTC_COLLECTION, roomId, data, record ? { updateTime: record.updateTime } : { createOnly: true });
        return res.json({ ok: true, seq });
      } catch (error) {
        if (!["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(error?.upstreamErrorStatus)) throw error;
      }
    }
    return callError(res, 503, "Обаждането е временно недостъпно.");
  });

  router.get("/rtc/:room", async (req, res) => {
    const roomId = req.params.room;
    const me = callIdentity(req.owner);
    if (!me) return callError(res, 401, "Нужен е вход в профила.");
    if (!validRoom(roomId)) return callError(res, 400, "Невалидна стая.");
    const since = Math.max(0, Number(req.query?.since) || 0);
    const room = (await getRtcStore().get(RTC_COLLECTION, roomId))?.data;
    if (!allowedInRoom(room, me) || (!room && isBoundRoom(roomId))) {
      return callError(res, 404, "Обаждането не е намерено.");
    }
    if (room && now() - room.updatedAt > roomLifetime) return callError(res, 410, "Разговорът приключи.");
    const eventsBySeq = new Map((room?.events || []).map((event) => [event.seq, event]));
    for (const event of [room?.offerEvent, room?.answerEvent]) {
      if (event) eventsBySeq.set(event.seq, event);
    }
    const events = [...eventsBySeq.values()]
      .filter((event) => event.seq > since && event.sender !== me && event.sender !== req.owner.email?.toLowerCase())
      .sort((a, b) => a.seq - b.seq)
      .map(({ seq, type, payload }) => ({ seq, type, payload }));
    return res.json({ events, ended: Boolean(room?.ended) });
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
