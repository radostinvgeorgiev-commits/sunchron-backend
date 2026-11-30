import crypto from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { userHandleFor } from "./directMessageService.js";

const COLLECTION = "synchron-media-v1";
const DOC_ID = "videos";
const MAX_VIDEOS = 200;

export function extractYouTubeId(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value) return "";
  const match = value.match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
  );
  return match ? match[1] : "";
}

function normalizeAuthor(owner = {}) {
  const id = userHandleFor(owner.email || owner.memoryOwnerId || owner.id || "");
  const name = String(owner.displayName || owner.name || "Канал")
    .trim()
    .slice(0, 60);
  return { id, name };
}

export class MediaChannelsService {
  constructor({ store = null } = {}) {
    this._store = store;
    this._mem = { videos: [], subscriptions: {} };
  }

  _docStore() {
    if (this._store) return this._store;
    try {
      this._store = createFirestoreDocumentStore();
      return this._store;
    } catch {
      return null;
    }
  }

  async _read() {
    const store = this._docStore();
    if (!store) return { videos: [...this._mem.videos], subscriptions: { ...this._mem.subscriptions } };
    try {
      const row = await store.get(COLLECTION, DOC_ID);
      const data = row?.data || row;
      return {
        videos: Array.isArray(data?.videos) ? data.videos : [],
        subscriptions: data?.subscriptions && typeof data.subscriptions === "object" ? { ...data.subscriptions } : {},
      };
    } catch {
      return { videos: [...this._mem.videos], subscriptions: { ...this._mem.subscriptions } };
    }
  }

  async _write(state) {
    const next = {
      videos: state.videos.slice(-MAX_VIDEOS),
      subscriptions: state.subscriptions || {},
      updatedAt: new Date().toISOString(),
    };
    this._mem = next;
    const store = this._docStore();
    if (!store) return;
    try {
      await store.commitOperations([
        { type: "set", collection: COLLECTION, id: DOC_ID, data: next },
      ]);
    } catch {}
  }

  _serialize(state, owner) {
    const me = normalizeAuthor(owner).id;
    const isOwner = owner?.role === "owner";
    const subs = state.subscriptions || {};
    return state.videos
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .map((v) => {
        const channelSubs = Array.isArray(subs[v.channelId]) ? subs[v.channelId] : [];
        return {
          id: v.id,
          kind: v.kind || (v.mediaUrl ? "upload" : v.liveRoomId ? "live" : "youtube"),
          youtubeId: v.youtubeId || "",
          mediaUrl: v.mediaUrl || "",
          liveRoomId: v.liveRoomId || "",
          title: v.title || "",
          channelId: v.channelId,
          channelName: v.channelName || "Канал",
          createdAt: v.createdAt,
          likesCount: (v.likes || []).length,
          liked: (v.likes || []).includes(me),
          subscribersCount: channelSubs.length,
          subscribed: channelSubs.includes(me),
          canDelete: v.channelId === me || isOwner,
        };
      });
  }

  async list(owner) {
    const state = await this._read();
    return this._serialize(state, owner);
  }

  async publish(owner, { title, videoUrl } = {}) {
    const author = normalizeAuthor(owner);
    if (!author.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    const youtubeId = extractYouTubeId(videoUrl);
    if (!youtubeId) {
      const err = new Error("Постави валиден YouTube или YouTube Shorts линк.");
      err.status = 400;
      throw err;
    }
    const cleanTitle = String(title || "").trim().slice(0, 120);
    const state = await this._read();
    state.videos.push({
      id: crypto.randomUUID(),
      kind: "youtube",
      youtubeId,
      title: cleanTitle,
      channelId: author.id,
      channelName: author.name,
      likes: [],
      createdAt: new Date().toISOString(),
    });
    await this._write(state);
    return this._serialize(state, owner);
  }

  async publishUploaded(owner, { title, mediaUrl } = {}) {
    const author = normalizeAuthor(owner);
    if (!author.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    const cleanUrl = String(mediaUrl || "").trim();
    if (!cleanUrl.startsWith("https://storage.googleapis.com/")) {
      const err = new Error("Невалиден адрес на видеото.");
      err.status = 400;
      throw err;
    }
    const state = await this._read();
    state.videos.push({
      id: crypto.randomUUID(),
      kind: "upload",
      mediaUrl: cleanUrl,
      title: String(title || "Ново видео").trim().slice(0, 120),
      channelId: author.id,
      channelName: author.name,
      likes: [],
      createdAt: new Date().toISOString(),
    });
    await this._write(state);
    return this._serialize(state, owner);
  }

  async startLive(owner, { title, liveRoomId } = {}) {
    const author = normalizeAuthor(owner);
    if (!author.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    const room = String(liveRoomId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    if (!room) {
      const err = new Error("Невалидна стая за излъчване.");
      err.status = 400;
      throw err;
    }
    const state = await this._read();
    state.videos.push({
      id: crypto.randomUUID(),
      kind: "live",
      liveRoomId: room,
      title: String(title || "🔴 Излъчване на живо").trim().slice(0, 120),
      channelId: author.id,
      channelName: author.name,
      likes: [],
      createdAt: new Date().toISOString(),
    });
    await this._write(state);
    return this._serialize(state, owner);
  }

  async toggleLike(owner, videoId) {
    const me = normalizeAuthor(owner).id;
    const state = await this._read();
    const video = state.videos.find((v) => v.id === videoId);
    if (!video) {
      const err = new Error("Видеото не е намерено.");
      err.status = 404;
      throw err;
    }
    video.likes = Array.isArray(video.likes) ? [...video.likes] : [];
    const idx = video.likes.indexOf(me);
    if (idx >= 0) video.likes.splice(idx, 1);
    else video.likes.push(me);
    await this._write(state);
    return this._serialize(state, owner);
  }

  async toggleSubscribe(owner, channelId) {
    const me = normalizeAuthor(owner).id;
    if (!me || !channelId) return this.list(owner);
    const state = await this._read();
    const list = Array.isArray(state.subscriptions[channelId]) ? [...state.subscriptions[channelId]] : [];
    const idx = list.indexOf(me);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(me);
    state.subscriptions[channelId] = list;
    await this._write(state);
    return this._serialize(state, owner);
  }

  async remove(owner, videoId) {
    const me = normalizeAuthor(owner).id;
    const isOwner = owner?.role === "owner";
    const state = await this._read();
    const idx = state.videos.findIndex((v) => v.id === videoId);
    if (idx < 0) return this._serialize(state, owner);
    if (state.videos[idx].channelId !== me && !isOwner) {
      const err = new Error("Нямаш права да изтриеш това видео.");
      err.status = 403;
      throw err;
    }
    state.videos.splice(idx, 1);
    await this._write(state);
    return this._serialize(state, owner);
  }
}

let singleton = null;
export function getMediaChannelsService() {
  if (!singleton) singleton = new MediaChannelsService();
  return singleton;
}
