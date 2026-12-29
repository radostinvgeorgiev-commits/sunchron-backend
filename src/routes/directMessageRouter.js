import crypto from "node:crypto";
import express from "express";
import { getDirectMessageService, directMessageHandleForOwner } from "../services/directMessageService.js";
import { createFirestoreDocumentStore } from "../services/firestoreDocumentStore.js";
import { getPushNotificationService, pushDeviceMutation, pushDeviceCookie, pushDeviceCookieValue, PUSH_DEVICE_COOKIE, PUSH_CONSENT_MAX_AGE_MS } from "../services/pushNotificationService.js";
import { logSafeError } from "../utils/safeLogging.js";

import { DEFAULT_GEMINI_CHAT_MODEL } from "../services/novariumService.js";
import {
  isVertexAiConfigured,
  requestVertexAiGeminiResponse,
} from "../services/vertexAiGeminiService.js";

const RTC_COLLECTION = "synchron-rtc-signals-v1";
// The cleanup removes a call room whose last signal is older than this: a
// call that never ended normally (see removeStaleCallRooms).
export const CALL_ROOM_MAX_AGE_HOURS = 24;
// An ended room waits this long for the other person to read the end; then
// the cleanup removes it even if nobody did.
const ENDED_ROOM_GRACE_MS = 2 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 50;
const CLEANUP_MAX_BATCHES = 20;
// A translation stays in this server's memory at most 10 minutes (and at
// most about 500 at a time); it is never stored.
const TRANSLATION_CACHE_TTL_MS = 10 * 60 * 1000;
const TRANSLATION_CACHE_MAX = 500;

// What stays of a room when the call ends: who is in it and the hang-up
// itself (and whether it was a decline), so the other person still learns
// of it. Offers, answers, network candidates (with IP addresses) and
// captions go at once.
function endedRoomData({ event, participants, currentAt }) {
  return {
    events: [{ ...event, payload: event.payload?.declined === true ? { declined: true } : {} }],
    seq: event.seq,
    participants,
    updatedAt: currentAt,
    endedAt: currentAt,
    ended: true,
    offerEvent: null,
    answerEvent: null,
  };
}

// Site-wide cleanup for the server timer: deletes call rooms whose last
// signal is older than `maxAgeHours` (24 by default) and ended rooms nobody
// read within 2 minutes; returns how many went. One run deletes up to 20
// batches of 50. Never throws: a failure is logged and the rest goes at the
// next run.
export async function removeStaleCallRooms(options = {}) {
  let removed = 0;
  try {
    // Options: { now, maxAgeHours, store, env }; all optional.
    const {
      now = Date.now(),
      maxAgeHours = CALL_ROOM_MAX_AGE_HOURS,
      store,
      env = process.env,
    } = options || {};
    const current = Number(typeof now === "function" ? now() : now);
    if (!Number.isFinite(current)) throw new TypeError("Invalid cleanup time.");
    const hours = Number(maxAgeHours) > 0 ? Number(maxAgeHours) : CALL_ROOM_MAX_AGE_HOURS;
    const db = store || createFirestoreDocumentStore({ env });
    // Each pass is one range filter on one field, which Firestore's automatic
    // single-field indexes serve. Found rooms are deleted, so the next query
    // finds the next ones. Only ended rooms have endedAt; every room ever
    // written has updatedAt.
    const passes = [
      { field: "endedAt", before: Math.floor(current - ENDED_ROOM_GRACE_MS) },
      { field: "updatedAt", before: Math.floor(current - hours * 60 * 60 * 1000) },
    ];
    let batches = 0;
    for (const { field, before } of passes) {
      while (batches < CLEANUP_MAX_BATCHES) {
        const found = await db.query(RTC_COLLECTION, {
          filters: [{ field, op: "LESS_THAN", value: before }],
          limit: CLEANUP_BATCH_SIZE,
        });
        if (!found.length) break;
        await db.commitOperations(
          found.map(({ id }) => ({ type: "delete", collection: RTC_COLLECTION, id })),
        );
        batches += 1;
        removed += found.length;
        if (found.length < CLEANUP_BATCH_SIZE) break;
      }
    }
  } catch (error) {
    logSafeError("[Calls] Stale room cleanup failure", error);
  }
  return removed;
}

export function createDirectMessageRouter({
  service = getDirectMessageService(),
  pushService = getPushNotificationService(),
  rtcStore,
  env = process.env,
  fetchImpl = globalThis.fetch,
  vertexTranslateImpl = requestVertexAiGeminiResponse,
  now = Date.now,
} = {}) {
  const router = express.Router();

  router.get("/ice-servers", async (req, res) => {
    const iceServers = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ];
    const cfTokenId = String(env.CF_TURN_TOKEN_ID || "").trim();
    const cfApiToken = String(env.CF_TURN_API_TOKEN || "").trim();
    if (cfTokenId && cfApiToken) {
      try {
        const cfResponse = await fetchImpl(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfTokenId)}/credentials/generate-ice-servers`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cfApiToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ ttl: 7200 }),
            signal: AbortSignal.timeout(5_000),
          },
        );
        if (cfResponse.ok) {
          const cfPayload = await cfResponse.json().catch(() => ({}));
          if (Array.isArray(cfPayload?.iceServers)) {
            iceServers.push(...cfPayload.iceServers);
          } else if (cfPayload?.iceServers && typeof cfPayload.iceServers === "object" && cfPayload.iceServers.urls) {
            iceServers.push(cfPayload.iceServers);
          }
        }
      } catch {
        // Fall back gracefully to STUN / coturn.
      }
    }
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
    res.setHeader("Cache-Control", "no-store");
    try {
      const threads = await service.listThreads(req.owner);
      res.json({ threads, recipientHandle: directMessageHandleForOwner(req.owner) });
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

  const pushCookieOptions = { httpOnly:true, secure:true, sameSite:"strict", path:"/" };
  const pushError = (res,error) => res.status([400,404,409].includes(error?.status)?error.status:503)
    .json({error:"Настройката за известия не е потвърдена.",code:[400,404,409].includes(error?.status)?error.code:"PUSH_UNAVAILABLE"});
  const pushGuard = (req,res,next) => {
    res.setHeader("Cache-Control","no-store");
    if(!req.owner?.memoryOwnerId)return res.status(401).json({error:"Влез в профила си."});
    if(!pushDeviceMutation(req))return res.status(403).json({error:"Невалиден източник на заявка."});
    next();
  };
  router.post("/push-token", pushGuard, async (req,res)=>{
    try{
      const previous=pushDeviceCookie(req);
      const binding=pushDeviceCookieValue(req.owner,req.body?.deviceId);
      if(previous&&binding!==`${previous.account}.${previous.deviceId}`)return res.status(409).json({code:"PUSH_DEVICE_CONFLICT",error:"Изключи предишното устройство първо."});
      const result=await pushService.registerToken(req.owner,req.body);
      if(result.enrolled!==true)return res.status(503).json({error:"Записването не е потвърдено."});
      res.cookie(PUSH_DEVICE_COOKIE,binding,{...pushCookieOptions,maxAge:PUSH_CONSENT_MAX_AGE_MS});
      res.json(result);
    }catch(error){pushError(res,error);}
  });
  router.post("/push-token/revoke",pushGuard,async(req,res)=>{
    try{
      const result=await pushService.revokeDevice(req.owner,req.body?.deviceId);
      const previous=pushDeviceCookie(req);
      if(result.revoked===true&&previous&&pushDeviceCookieValue(req.owner,req.body?.deviceId)===`${previous.account}.${previous.deviceId}`)res.clearCookie(PUSH_DEVICE_COOKIE,pushCookieOptions);
      res.json(result);
    }catch(error){pushError(res,error);}
  });

  router.post("/", async (req, res) => {
    try {
      const message = await service.sendMessage(req.owner, {
        to: req.body?.to,
        body: req.body?.body,
        attachment: req.body?.attachment || null,
      });
      // Message persistence and push provider acceptance are separate.
      // No urgency based on untrusted chat text; no sender, body, or room
      // identifier leaves the application in the generic lockscreen alert.
      if (message?.durableCommitConfirmed !== true || typeof message.id !== "string" || !message.id) return res.status(503).json({
        code: "DM_COMMIT_UNCERTAIN", error: "Записът не е потвърден. Провери разговора, преди да повториш."
      });
      try { await pushService.notifyUser(message.to); } catch {}
      // Do not disclose whether the recipient has registered devices or
      // received a lockscreen alert to the sender.
      res.status(201).json({ message, push: {status:"not_verified"} });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно изпращане.", ...(/^DM_(?:STORAGE_UNAVAILABLE|WRITE_BUSY|COMMIT_UNCERTAIN)$/u.test(error.code || "") ? { code: error.code } : {}) });
    }
  });

  // Only in this server's memory: each translation goes when its 10 minutes
  // are up, even if nobody asks for it again. The map keeps the order in
  // which entries were made, so the oldest is always first.
  const translateCache = new Map();
  let pruneTimer = null;
  const pruneTranslations = () => {
    pruneTimer = null;
    const currentAt = now();
    for (const [key, entry] of translateCache) {
      const left = TRANSLATION_CACHE_TTL_MS - (currentAt - entry.at);
      if (left > 0) {
        pruneTimer = setTimeout(pruneTranslations, left).unref();
        return;
      }
      translateCache.delete(key);
    }
  };
  const cachedTranslation = (key) => {
    const entry = translateCache.get(key);
    return entry && now() - entry.at < TRANSLATION_CACHE_TTL_MS ? entry.result : null;
  };
  const rememberTranslation = (key, result) => {
    if (translateCache.size > TRANSLATION_CACHE_MAX) translateCache.clear();
    translateCache.delete(key);
    translateCache.set(key, { result, at: now() });
    pruneTimer ||= setTimeout(pruneTranslations, TRANSLATION_CACHE_TTL_MS).unref();
  };

  router.post("/translate", async (req, res) => {
    try {
      const text = String(req.body?.text || "").trim().slice(0, 1000);
      const requestedLang = String(req.body?.targetLang || "bg").trim().toLowerCase();
      const targetLang = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/u.test(requestedLang) ? requestedLang : "bg";
      if (!text) return res.json({ translated: "", sameLanguage: true });
      const cacheKey = `${targetLang}::${text}`;
      const cached = cachedTranslation(cacheKey);
      if (cached) return res.json(cached);
      const prompt = `Translate the following chat message into language code "${targetLang}". If it is already in "${targetLang}", return it unchanged. Reply ONLY with the translated text, nothing else:\n\n${text}`;
      let translated = "";
      if (isVertexAiConfigured(env)) {
        try {
          const vertexResult = await vertexTranslateImpl({
            input: [{ role: "user", content: prompt }],
            temperature: 0.1,
            maxTokens: 400,
            signal: AbortSignal.timeout(10_000),
            env,
            fetchImpl,
          });
          translated = String(vertexResult?.text || "").trim();
        } catch {
          translated = "";
        }
      }
      if (!translated) {
        const apiKey = String(env.GEMINI_API_KEY || "").trim();
        if (apiKey) {
          const model = env.GEMINI_MODEL || DEFAULT_GEMINI_CHAT_MODEL;
          const response = await fetchImpl(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
              signal: AbortSignal.timeout(10_000),
              body: JSON.stringify({
                contents: [
                  {
                    role: "user",
                    parts: [{ text: prompt }],
                  },
                ],
                generationConfig: { temperature: 0.1, maxOutputTokens: 400 },
              }),
            },
          );
          const payload = await response.json().catch(() => ({}));
          if (response.ok) {
            translated = String(payload?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
          }
        }
      }
      if (!translated) return res.json({ translated: text, sameLanguage: true, unavailable: true });
      const result = {
        translated,
        sameLanguage: translated.toLowerCase() === text.toLowerCase(),
      };
      rememberTranslation(cacheKey, result);
      return res.json(result);
    } catch {
      return res.json({ translated: String(req.body?.text || "").slice(0, 1000), sameLanguage: true, unavailable: true });
    }
  });

  // Firestore preconditions serialize signals even when Cloud Run serves the
  // two participants on different instances.
  const getRtcStore = () => (rtcStore ||= createFirestoreDocumentStore({ env }));
  const roomLifetime = 4 * 60 * 60 * 1000;
  const callError = (res, status, error) => res.status(status).json({ error });
  const callIdentity = directMessageHandleForOwner;
  const allowedInRoom = (room, me) => !room?.participants || room.participants.includes(me);
  const isBoundRoom = (roomId) => roomId.startsWith("nv2_");
  const validRoom = (roomId) => /^[a-zA-Z0-9_-]{1,48}$/u.test(roomId);
  // A bound call needs an actual offer-shaped SDP, not arbitrary JSON or
  // a chat link. This is a bounded descriptor check, not media negotiation.
  const validOfferDescriptor = (payload) => payload?.type === "offer" &&
    typeof payload.sdp === "string" && payload.sdp.length <= 20_000 &&
    /^v=0\r?\n/u.test(payload.sdp) && /^m=(?:audio|video) [0-9]+ [^\r\n]+/mu.test(payload.sdp);
  const FRESH_OFFER_MS = 60_000;
  // A room without a valid time counts as stale.
  const roomExpired = (room, currentAt) =>
    !Number.isFinite(room.updatedAt) || currentAt - room.updatedAt > roomLifetime;
  const endedBy = (room) => (room.events || []).find((event) => event.type === "hangup")?.sender;
  // Once the other person has read the end (GET) or hung up too, its room
  // goes. Best effort: removeStaleCallRooms removes whatever is left.
  const removeEndedRoom = async (store, roomId, record, me) => {
    if (!record?.data?.ended || endedBy(record.data) === me) return;
    try {
      await store.delete(RTC_COLLECTION, roomId, record.updateTime ? { updateTime: record.updateTime } : {});
    } catch {
      // Already gone, or changed meanwhile.
    }
  };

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
        !validPayload || JSON.stringify(payload).length > 20_000 ||
        (isBoundRoom(roomId) && type === "offer" && !validOfferDescriptor(payload))) {
      return callError(res, 400, "Невалиден сигнал за обаждане.");
    }
    const retryId = typeof eventId === "string" && /^[a-z0-9-]{1,48}$/iu.test(eventId) ? eventId : null;
    const store = getRtcStore();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const record = await store.get(RTC_COLLECTION, roomId, { includeMetadata: true });
        const room = record?.data;
        const currentAt = now();
        if (!allowedInRoom(room, me)) return callError(res, 404, "Обаждането не е намерено.");
        // A bound room that is not there has ended and been removed (or was
        // never made); only an offer starts one.
        if (!room && isBoundRoom(roomId) && type !== "offer") {
          return callError(res, 410, "Разговорът приключи.");
        }
        const currentEvents = room?.events || [];
        const duplicate = retryId && currentEvents.find((event) => event.sender === me && event.id === retryId);
        if (duplicate) return res.json({ ok: true, seq: duplicate.seq });
        if (room && (room.ended || roomExpired(room, currentAt))) {
          // Only the other person's own hang-up removes the room here. A late
          // candidate or caption leaves it, so their next read still learns
          // how the call ended (and whether it was declined).
          if (type === "hangup") await removeEndedRoom(store, roomId, record, me);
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
        const event = { seq, sender: me, type, payload, id: retryId, createdAt: currentAt };
        const data = type === "hangup"
          ? endedRoomData({ event, participants, currentAt })
          : {
              events: [...currentEvents, event].slice(-150), seq, participants, updatedAt: currentAt, ended: false,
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

  router.get("/rtc/:room/incoming", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const roomId = req.params.room;
    const me = callIdentity(req.owner);
    if (!me) return callError(res, 401, "Нужен е вход в профила.");
    if (!validRoom(roomId) || !isBoundRoom(roomId)) return callError(res, 404, "Обаждането не е намерено.");
    try {
      const record = await getRtcStore().get(RTC_COLLECTION, roomId, { includeMetadata: true });
      const room = record?.data;
      const offer = room?.offerEvent;
      const caller = offer?.sender;
      const offerAge = now() - offer?.createdAt;
      if (!Number.isFinite(offerAge) || offerAge < 0 || offerAge > FRESH_OFFER_MS ||
          !validOfferDescriptor(offer?.payload) || !Array.isArray(room?.participants) || room.participants.length !== 2 ||
          !room.participants.includes(me) || !room.participants.includes(caller) ||
          caller === me || room.ended || room.answerEvent || roomExpired(room, now()))
        return callError(res, 404, "Обаждането не е намерено.");
      return res.json({ caller });
    } catch {
      return callError(res, 503, "Обаждането е временно недостъпно.");
    }
  });

  router.get("/rtc/:room", async (req, res) => {
    const roomId = req.params.room;
    const me = callIdentity(req.owner);
    if (!me) return callError(res, 401, "Нужен е вход в профила.");
    if (!validRoom(roomId)) return callError(res, 400, "Невалидна стая.");
    const since = Math.max(0, Number(req.query?.since) || 0);
    const store = getRtcStore();
    const record = await store.get(RTC_COLLECTION, roomId, { includeMetadata: true });
    const room = record?.data;
    if (!allowedInRoom(room, me) || (!room && isBoundRoom(roomId))) {
      return callError(res, 404, "Обаждането не е намерено.");
    }
    if (room && roomExpired(room, now())) return callError(res, 410, "Разговорът приключи.");
    const eventsBySeq = new Map((room?.events || []).map((event) => [event.seq, event]));
    for (const event of [room?.offerEvent, room?.answerEvent]) {
      if (event) eventsBySeq.set(event.seq, event);
    }
    const events = [...eventsBySeq.values()]
      .filter((event) => event.seq > since && event.sender !== me && event.sender !== req.owner.email?.toLowerCase())
      .sort((a, b) => a.seq - b.seq)
      .map(({ seq, type, payload }) => ({ seq, type, payload }));
    // This answer tells the other person that the call ended.
    await removeEndedRoom(store, roomId, record, me);
    return res.json({ events, ended: Boolean(room?.ended) });
  });

  router.post("/:id/react", async (req, res) => {
    try {
      const message = await service.toggleReaction(req.owner, req.params.id, req.body?.emoji);
      res.json({ message });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешна реакция.", ...(/^DM_(?:STORAGE_UNAVAILABLE|WRITE_BUSY|COMMIT_UNCERTAIN)$/u.test(error.code || "") ? { code: error.code } : {}) });
    }
  });

  return router;
}
