import crypto from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { userHandleFor } from "./directMessageService.js";
import { logSafeError } from "../utils/safeLogging.js";

const COLLECTION = "synchron-media-v1";
const DOC_ID = "videos";
// The whole list is one document; this cap keeps it small.
const MAX_VIDEOS = 200;
// One channel keeps at most this many entries; at that size a new post
// pushes out the channel's own oldest entry (roomFor).
const MAX_CHANNEL_VIDEOS = 20;
// File deletes that did not go through wait in the list document for the
// cleanup timer. The cap only guards the document size.
const MAX_PENDING_FILE_DELETES = 2000;
const WRITE_ATTEMPTS = 5;
// Files are deleted a few at a time; the cleanup timer takes at most 20 a run.
const DELETE_CHUNK = 5;
const SWEEP_LIMIT = 20;
const DELETE_TIMEOUT_MS = 10_000;
const NO_CHANGE = Symbol("media-no-change");

export const DEFAULT_MEDIA_BUCKET = "novariumai-media-eu";
const STORAGE_ORIGIN = "https://storage.googleapis.com";
const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
// Exactly the names the upload gives: videos/<ms time>-<12 hex>.<mp4|webm|mov>.
const UPLOADED_VIDEO_OBJECT = /^videos\/\d{1,16}-[0-9a-f]{12}\.(?:mp4|webm|mov)$/u;
const BUCKET_NAME = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/u;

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

// Every handle a person's channel can carry. A channel is named after the
// email, or after the data owner id (then the sign-in id) when there is no
// email (normalizeAuthor); each of these keys belongs to that person alone.
export function mediaChannelHandlesFor(identity = {}) {
  const handles = [identity?.email, identity?.memoryOwnerId, identity?.id]
    .map((key) => (typeof key === "string" ? userHandleFor(key) : ""))
    .filter(Boolean);
  return [...new Set(handles)];
}

export function mediaBucketName(env = process.env) {
  return String(env?.MEDIA_BUCKET || DEFAULT_MEDIA_BUCKET).trim();
}

// The Cloud Storage object behind a video address, only for an upload of
// ours: https://storage.googleapis.com/<our bucket>/videos/<upload name>.
// Any other host, bucket, folder or shape gives "".
export function mediaObjectNameFromUrl(mediaUrl, bucket = mediaBucketName()) {
  const name = String(bucket || "");
  if (typeof mediaUrl !== "string" || !BUCKET_NAME.test(name)) return "";
  const prefix = `${STORAGE_ORIGIN}/${name}/`;
  if (!mediaUrl.startsWith(prefix)) return "";
  const objectName = mediaUrl.slice(prefix.length);
  return UPLOADED_VIDEO_OBJECT.test(objectName) ? objectName : "";
}

function mediaError(message, status, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

async function discardBody(response) {
  try {
    await response?.body?.cancel?.();
  } catch {
    // Nothing to free.
  }
}

// Upload and delete of video files in Cloud Storage, both with the runtime's
// own service identity (metadata server) and the same fetch.
export function createMediaStorage({
  env = process.env,
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = DELETE_TIMEOUT_MS,
} = {}) {
  async function accessToken() {
    try {
      const response = await fetchImpl(METADATA_TOKEN_URL, {
        headers: { "Metadata-Flavor": "Google" },
      });
      if (!response.ok) return null;
      const data = await response.json().catch(() => ({}));
      return data.access_token || null;
    } catch {
      return null;
    }
  }

  return Object.freeze({
    bucket: () => mediaBucketName(env),
    async upload({ objectName, contentType, body }) {
      if (!UPLOADED_VIDEO_OBJECT.test(String(objectName || ""))) {
        throw mediaError("Невалидно име на видео файла.", 500, "MEDIA_FILE_INVALID");
      }
      const bucket = mediaBucketName(env);
      const token = await accessToken();
      if (!token) return { uploaded: false, reason: "no-identity" };
      const response = await fetchImpl(
        `${STORAGE_ORIGIN}/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(objectName)}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType },
          body,
        },
      );
      await discardBody(response);
      if (!response.ok) return { uploaded: false, reason: "rejected" };
      return { uploaded: true, mediaUrl: `${STORAGE_ORIGIN}/${bucket}/${objectName}` };
    },
    // Deletes one uploaded video file. A file that is already gone counts
    // as deleted; anything else that fails throws.
    async deleteObject(objectName) {
      const name = String(objectName || "");
      const bucket = mediaBucketName(env);
      if (!UPLOADED_VIDEO_OBJECT.test(name) || !BUCKET_NAME.test(bucket)) {
        throw mediaError("Невалидно име на видео файла.", 400, "MEDIA_FILE_INVALID");
      }
      const token = await accessToken();
      if (!token) {
        throw mediaError("Хранилището за видеа не е достъпно.", 503, "MEDIA_STORAGE_UNAVAILABLE");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(
          `${STORAGE_ORIGIN}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
          },
        );
      } catch (cause) {
        const error = mediaError("Хранилището за видеа не отговори.", 503, "MEDIA_STORAGE_UNAVAILABLE");
        error.cause = cause;
        throw error;
      } finally {
        clearTimeout(timer);
      }
      await discardBody(response);
      if (response.status === 404) return { deleted: true, alreadyGone: true };
      if (!response.ok) {
        // Storage's own status (403: no right to delete) goes to the log.
        throw mediaError("Видео файлът не беше изтрит.", response.status, "MEDIA_FILE_DELETE_FAILED");
      }
      return { deleted: true, alreadyGone: false };
    },
  });
}

function copyState(data) {
  const subscriptions =
    data?.subscriptions && typeof data.subscriptions === "object"
      ? Object.fromEntries(
          Object.entries(data.subscriptions).map(([channelId, people]) => [
            channelId,
            Array.isArray(people) ? [...people] : people,
          ]),
        )
      : {};
  return {
    videos: Array.isArray(data?.videos)
      ? data.videos
          .filter((video) => video && typeof video === "object")
          .map((video) => ({ ...video, likes: Array.isArray(video.likes) ? [...video.likes] : [] }))
      : [],
    subscriptions,
    pendingFileDeletes: Array.isArray(data?.pendingFileDeletes)
      ? data.pendingFileDeletes.filter(
          (name) => typeof name === "string" && UPLOADED_VIDEO_OBJECT.test(name),
        )
      : [],
  };
}

function channelHandles(handle) {
  const handles = [...new Set(Array.isArray(handle) ? handle : [handle])];
  // Only whole handles as userHandleFor makes them; an email or a part of a
  // handle never matches anyone.
  const valid = handles.length > 0 && handles.every(
    (item) => typeof item === "string" && item.length === 14 && item.startsWith("u_") && userHandleFor(item) === item,
  );
  if (!valid) throw mediaError("Невалиден канал.", 400, "MEDIA_CHANNEL_INVALID");
  return new Set(handles);
}

function videoKind(video) {
  return video.kind || (video.mediaUrl ? "upload" : video.liveRoomId ? "live" : "youtube");
}

// Where a new entry of `channelId` finds its place: -1 when there is room,
// the index of the poster's own entry that leaves for it, or LIST_FULL. A
// channel at its limit gives up its own oldest entry, and so does a poster
// with an entry in a full list. A full list never takes another person's
// entry: one person's post never removes someone else's video or its file
// (AGENTS.md: owner isolation). A poster with no entry in a full list is
// refused until someone takes an entry down. One entry leaves at most, so a
// channel over the limit from before keeps its size. The list is kept
// oldest first.
const LIST_FULL = -2;

function roomFor(videos, channelId) {
  let own = 0;
  let oldestOwn = -1;
  videos.forEach((video, index) => {
    if (video.channelId !== channelId) return;
    own += 1;
    if (oldestOwn < 0) oldestOwn = index;
  });
  if (own >= MAX_CHANNEL_VIDEOS) return oldestOwn;
  if (videos.length < MAX_VIDEOS) return -1;
  return own > 0 ? oldestOwn : LIST_FULL;
}

function listFullError() {
  return mediaError(
    `„Медия“ е пълна: ${MAX_VIDEOS} записа на всички хора заедно. Ще можеш да публикуваш, когато някой махне свой запис.`,
    409,
    "MEDIA_FULL",
  );
}

function addVideo(draft, leaving, entry) {
  const index = roomFor(draft.videos, entry.channelId);
  if (index === LIST_FULL) throw listFullError();
  if (index >= 0) leaving.push(...draft.videos.splice(index, 1));
  draft.videos.push(entry);
}

// A write that lost the race with another write: read again and retry.
function isWriteConflict(error) {
  return (
    [409, 412].includes(Number(error?.upstreamStatus)) ||
    ["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(
      String(error?.upstreamErrorStatus || ""),
    )
  );
}

function storeUnavailable(cause) {
  const error = mediaError("Видеата временно не са достъпни. Опитай пак.", 503, "MEDIA_STORE_UNAVAILABLE");
  error.cause = cause;
  return error;
}

export class MediaChannelsService {
  constructor({ store = null, storage = null, env = process.env } = {}) {
    this._store = store;
    this._storage = storage || createMediaStorage({ env });
    this._mem = { videos: [], subscriptions: {} };
    this._memVersion = 0;
  }

  get storage() {
    return this._storage;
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

  // For showing the list: falls back to the last copy this process saw.
  async _read() {
    const store = this._docStore();
    if (!store) return copyState(this._mem);
    try {
      const row = await store.get(COLLECTION, DOC_ID);
      return copyState(row?.data || row);
    } catch {
      return copyState(this._mem);
    }
  }

  // For a change: the stored list and its version, or an error.
  async _readCurrent() {
    const store = this._docStore();
    if (!store) return { state: copyState(this._mem), version: this._memVersion, memory: true };
    let row;
    try {
      row = await store.get(COLLECTION, DOC_ID, { includeMetadata: true });
    } catch (error) {
      throw storeUnavailable(error);
    }
    return {
      state: copyState(row?.data || row),
      version: row?.updateTime || null,
      exists: Boolean(row),
    };
  }

  // Writes only over the version that was read, so a change made at the same
  // time is never overwritten (a removed video can not come back).
  async _commit(next, current) {
    if (current.memory) {
      if (current.version !== this._memVersion) return false;
      this._mem = next;
      this._memVersion += 1;
      return true;
    }
    const precondition = current.version
      ? { updateTime: current.version }
      : current.exists
        ? {}
        : { createOnly: true };
    try {
      await this._docStore().commitOperations([
        { type: "set", collection: COLLECTION, id: DOC_ID, data: next, ...precondition },
      ]);
    } catch (error) {
      if (isWriteConflict(error)) return false;
      throw storeUnavailable(error);
    }
    this._mem = next;
    return true;
  }

  // Read, change and write the list. Videos that leave it (taken off, or the
  // entry roomFor picks to make room for a new one) have their uploaded
  // files queued in the same write and deleted right after it.
  async _change(mutate) {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const current = await this._readCurrent();
      const draft = copyState(current.state);
      const leaving = [];
      const result = mutate(draft, leaving);
      if (result === NO_CHANGE) {
        return { state: current.state, result: null, files: { deleted: 0, pending: 0, skipped: 0 } };
      }
      const { queued, skipped } = this._queueFiles(draft, leaving);
      const next = {
        videos: draft.videos,
        subscriptions: draft.subscriptions,
        ...(draft.pendingFileDeletes.length ? { pendingFileDeletes: draft.pendingFileDeletes } : {}),
        updatedAt: new Date().toISOString(),
      };
      if (!(await this._commit(next, current))) continue;
      const files = await this._deleteFiles(queued);
      return { state: next, result, files: { ...files, skipped } };
    }
    throw mediaError("Списъкът с видеа се промени в същия момент. Опитай пак.", 503, "MEDIA_BUSY");
  }

  _queueFiles(draft, leaving) {
    const bucket = this._storage.bucket();
    // A file another entry still shows is never deleted.
    const inUse = new Set(
      draft.videos.map((video) => mediaObjectNameFromUrl(video.mediaUrl, bucket)).filter(Boolean),
    );
    const queued = [];
    let skipped = 0;
    for (const video of leaving) {
      // YouTube and live entries have no file here.
      if (!video?.mediaUrl) continue;
      const objectName = mediaObjectNameFromUrl(video.mediaUrl, bucket);
      if (!objectName || inUse.has(objectName)) skipped += 1;
      else if (!queued.includes(objectName)) queued.push(objectName);
    }
    if (queued.length) {
      draft.pendingFileDeletes = [...new Set([...draft.pendingFileDeletes, ...queued])].slice(
        -MAX_PENDING_FILE_DELETES,
      );
    }
    return { queued, skipped };
  }

  // Deletes the files a few at a time and settles the pending list: deleted
  // ones leave it, failed ones move to its end. Never throws: a failure is
  // logged once and the file waits for the cleanup timer.
  async _deleteFiles(objectNames) {
    if (!objectNames.length) return { deleted: 0, pending: 0 };
    const done = [];
    const failed = [];
    let failure = null;
    for (let index = 0; index < objectNames.length && !failure; index += DELETE_CHUNK) {
      const chunk = objectNames.slice(index, index + DELETE_CHUNK);
      const outcomes = await Promise.allSettled(
        chunk.map((name) => Promise.resolve().then(() => this._storage.deleteObject(name))),
      );
      outcomes.forEach((outcome, position) => {
        if (outcome.status === "fulfilled") {
          done.push(chunk[position]);
        } else {
          failed.push(chunk[position]);
          failure ||= outcome.reason;
        }
      });
    }
    if (done.length || failed.length) {
      try {
        await this._settleQueue(done, failed);
      } catch (error) {
        failure ||= error;
      }
    }
    if (failure) logSafeError("[Media] Video file delete failure", failure);
    return { deleted: done.length, pending: objectNames.length - done.length };
  }

  async _settleQueue(done, failed) {
    const gone = new Set(done);
    const retry = new Set(failed);
    await this._change((draft) => {
      const before = draft.pendingFileDeletes;
      const stay = before.filter((name) => !gone.has(name) && !retry.has(name));
      const next = [...stay, ...before.filter((name) => retry.has(name))];
      if (next.length === before.length && next.every((name, index) => name === before[index])) {
        return NO_CHANGE;
      }
      draft.pendingFileDeletes = next;
      return null;
    });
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
          kind: videoKind(v),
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
    const { state } = await this._change((draft, leaving) => {
      addVideo(draft, leaving, {
        id: crypto.randomUUID(),
        kind: "youtube",
        youtubeId,
        title: cleanTitle,
        channelId: author.id,
        channelName: author.name,
        likes: [],
        createdAt: new Date().toISOString(),
      });
      return null;
    });
    return this._serialize(state, owner);
  }

  // Before an upload: no file goes up for a person who is not signed in,
  // while the list cannot be read, or when the list is full and holds no
  // entry of this person to make room (roomFor). A list that fills up
  // between this check and the write refuses there, and the upload route
  // deletes the file.
  async assertCanUpload(owner) {
    const author = normalizeAuthor(owner);
    if (!author.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    const { state } = await this._readCurrent();
    if (roomFor(state.videos, author.id) === LIST_FULL) throw listFullError();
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
    const { state } = await this._change((draft, leaving) => {
      addVideo(draft, leaving, {
        id: crypto.randomUUID(),
        kind: "upload",
        mediaUrl: cleanUrl,
        title: String(title || "Ново видео").trim().slice(0, 120),
        channelId: author.id,
        channelName: author.name,
        likes: [],
        createdAt: new Date().toISOString(),
      });
      return null;
    });
    return this._serialize(state, owner);
  }

  // The upload's file when its video did not reach the list. A file that an
  // entry shows stays: the write went through after all. Otherwise the name
  // waits in the pending list while the file is deleted, so a failed delete
  // is retried by the cleanup timer like any other. When the list cannot be
  // read or written, the file is deleted once without these checks, as
  // before: then a video whose write went through but answered with an
  // error can lose its file, and a failed delete is not retried.
  async discardUploadedFile(objectName) {
    const name = String(objectName || "");
    if (UPLOADED_VIDEO_OBJECT.test(name)) {
      const bucket = this._storage.bucket();
      let shown = false;
      try {
        await this._change((draft) => {
          shown = draft.videos.some((video) => mediaObjectNameFromUrl(video.mediaUrl, bucket) === name);
          if (shown || draft.pendingFileDeletes.includes(name)) return NO_CHANGE;
          draft.pendingFileDeletes = [...draft.pendingFileDeletes, name].slice(-MAX_PENDING_FILE_DELETES);
          return null;
        });
        if (shown) return false;
        const { deleted } = await this._deleteFiles([name]);
        return deleted === 1;
      } catch (error) {
        logSafeError("[Media] Unlisted upload queue failure", error);
      }
    }
    try {
      await this._storage.deleteObject(name);
      return true;
    } catch (error) {
      logSafeError("[Media] Unlisted upload delete failure", error);
      return false;
    }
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
    const { state } = await this._change((draft, leaving) => {
      addVideo(draft, leaving, {
        id: crypto.randomUUID(),
        kind: "live",
        liveRoomId: room,
        title: String(title || "🔴 Излъчване на живо").trim().slice(0, 120),
        channelId: author.id,
        channelName: author.name,
        likes: [],
        createdAt: new Date().toISOString(),
      });
      return null;
    });
    return this._serialize(state, owner);
  }

  async toggleLike(owner, videoId) {
    const me = normalizeAuthor(owner).id;
    const { state } = await this._change((draft) => {
      const video = draft.videos.find((v) => v.id === videoId);
      if (!video) {
        const err = new Error("Видеото не е намерено.");
        err.status = 404;
        throw err;
      }
      const idx = video.likes.indexOf(me);
      if (idx >= 0) video.likes.splice(idx, 1);
      else video.likes.push(me);
      return null;
    });
    return this._serialize(state, owner);
  }

  async toggleSubscribe(owner, channelId) {
    const me = normalizeAuthor(owner).id;
    if (!me || !channelId) return this.list(owner);
    const { state } = await this._change((draft) => {
      const list = Array.isArray(draft.subscriptions[channelId]) ? [...draft.subscriptions[channelId]] : [];
      const idx = list.indexOf(me);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(me);
      draft.subscriptions[channelId] = list;
      return null;
    });
    return this._serialize(state, owner);
  }

  // The channel's own person or the site owner takes a video off the list;
  // an uploaded file goes from Cloud Storage with it. Besides these two, a
  // new post removes only the poster's own oldest entry (roomFor), and
  // account deletion removes all of a person's entries (purgeChannelVideos).
  async remove(owner, videoId) {
    const me = normalizeAuthor(owner).id;
    const isOwner = owner?.role === "owner";
    const { state } = await this._change((draft, leaving) => {
      const idx = draft.videos.findIndex((v) => v.id === videoId);
      if (idx < 0) return NO_CHANGE;
      if (draft.videos[idx].channelId !== me && !isOwner) {
        const err = new Error("Нямаш права да изтриеш това видео.");
        err.status = 403;
        throw err;
      }
      leaving.push(...draft.videos.splice(idx, 1));
      return null;
    });
    return this._serialize(state, owner);
  }

  // Account deletion (accountDataService.js): every video of the person's
  // channel handle(s) with its uploaded file, their likes, their
  // subscriptions and their own channel's subscriber list. Matches whole
  // handles only. Throws when the list can not be read or written; a file
  // delete that fails is retried by the cleanup timer.
  async purgeChannelVideos(handle) {
    const handles = channelHandles(handle);
    const { result, files } = await this._change((draft, leaving) => {
      const counts = { videos: 0, likes: 0, subscriptions: 0, subscribers: 0 };
      let ownLists = 0;
      draft.videos = draft.videos.filter((video) => {
        if (handles.has(video.channelId)) {
          leaving.push(video);
          counts.videos += 1;
          return false;
        }
        const likes = video.likes.filter((id) => !handles.has(id));
        counts.likes += video.likes.length - likes.length;
        video.likes = likes;
        return true;
      });
      const kept = [];
      for (const [channelId, people] of Object.entries(draft.subscriptions)) {
        if (handles.has(channelId)) {
          // The person's own channel: its subscriber list goes whole.
          ownLists += 1;
          counts.subscribers += Array.isArray(people) ? people.length : 0;
          continue;
        }
        if (!Array.isArray(people)) {
          kept.push([channelId, people]);
          continue;
        }
        const left = people.filter((id) => !handles.has(id));
        counts.subscriptions += people.length - left.length;
        kept.push([channelId, left]);
      }
      draft.subscriptions = Object.fromEntries(kept);
      if (!counts.videos && !counts.likes && !counts.subscriptions && !ownLists) return NO_CHANGE;
      return counts;
    });
    return {
      ...(result || { videos: 0, likes: 0, subscriptions: 0, subscribers: 0 }),
      filesDeleted: files.deleted,
      filesPending: files.pending,
      filesSkipped: files.skipped,
    };
  }

  // Data copy (accountDataService.js): the person's own videos, how many
  // follow their channel, the channels they follow and the videos they
  // liked. Other people appear only as channel names and counts. Throws when
  // the list can not be read, so a copy is never silently missing it.
  async exportChannelVideos(handle) {
    const handles = channelHandles(handle);
    const { state } = await this._readCurrent();
    const names = new Map();
    for (const video of state.videos) {
      if (video.channelId && !names.has(video.channelId)) {
        names.set(video.channelId, String(video.channelName || ""));
      }
    }
    const subscriptions = Object.entries(state.subscriptions);
    return {
      videos: state.videos
        .filter((video) => handles.has(video.channelId))
        .map((video) => ({
          id: String(video.id || ""),
          kind: videoKind(video),
          title: String(video.title || ""),
          ...(video.youtubeId ? { youtubeId: String(video.youtubeId) } : {}),
          ...(video.mediaUrl ? { mediaUrl: String(video.mediaUrl) } : {}),
          ...(video.liveRoomId ? { liveRoomId: String(video.liveRoomId) } : {}),
          channelName: String(video.channelName || ""),
          createdAt: video.createdAt || null,
          likesCount: video.likes.length,
        })),
      channelSubscribers: subscriptions
        .filter(([channelId, people]) => handles.has(channelId) && Array.isArray(people))
        .reduce((sum, [, people]) => sum + people.length, 0),
      subscriptions: subscriptions
        .filter(([, people]) => Array.isArray(people) && people.some((id) => handles.has(id)))
        .map(([channelId]) => ({ channelId, channelName: names.get(channelId) || "" })),
      likedVideos: state.videos
        .filter((video) => video.likes.some((id) => handles.has(id)))
        .map((video) => ({
          id: String(video.id || ""),
          title: String(video.title || ""),
          channelName: String(video.channelName || ""),
        })),
    };
  }

  // Cleanup timer: retries up to `limit` file deletes that did not go
  // through. Never throws; a failure is logged once and retried next run.
  async retryPendingFileDeletes({ limit = SWEEP_LIMIT } = {}) {
    try {
      const { state } = await this._readCurrent();
      if (!state.pendingFileDeletes.length) return 0;
      const size = Math.min(Math.max(Math.floor(Number(limit)) || 1, 1), 100);
      const { deleted } = await this._deleteFiles(state.pendingFileDeletes.slice(0, size));
      return deleted;
    } catch (error) {
      logSafeError("[Media] Pending file delete failure", error);
      return 0;
    }
  }
}

let singleton = null;
export function getMediaChannelsService() {
  if (!singleton) singleton = new MediaChannelsService();
  return singleton;
}

// For the server's 10-minute cleanup timer; takes no arguments and never
// throws.
export async function retryPendingVideoFileDeletes() {
  try {
    return await getMediaChannelsService().retryPendingFileDeletes();
  } catch (error) {
    logSafeError("[Media] Pending file delete failure", error);
    return 0;
  }
}
