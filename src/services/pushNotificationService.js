import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { userHandleFor } from "./directMessageService.js";

const COLLECTION = "synchron-push-tokens-v1";
const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || "handy-boulevard-479120-q9";

// The key a person's tokens are kept under: the email when there is one,
// else the profile id. A plain string is used as it is.
function ownerHandle(owner) {
  const key =
    typeof owner === "string"
      ? owner
      : owner?.email || owner?.memoryOwnerId || owner?.id;
  return userHandleFor(key || "");
}

async function getGoogleAccessToken() {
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

export class PushNotificationService {
  constructor({ store = null, fetchImpl = globalThis.fetch, getToken = getGoogleAccessToken } = {}) {
    this._store = store;
    this._fetch = fetchImpl;
    this._getToken = getToken;
    this._mem = new Map();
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

  async registerToken(owner, fcmToken) {
    const handle = ownerHandle(owner);
    const token = String(fcmToken || "").trim();
    if (!handle || !token || token.length > 512) return { ok: false };
    const existing = await this._getTokens(handle);
    const next = [...new Set([...existing, token])].slice(-5);
    this._mem.set(handle, next);
    const store = this._docStore();
    if (store) {
      try {
        await store.commitOperations([
          {
            type: "set",
            collection: COLLECTION,
            id: handle,
            data: { tokens: next, updatedAt: new Date().toISOString() },
          },
        ]);
      } catch {}
    }
    return { ok: true, count: next.length };
  }

  // Account deletion: the person's device tokens go, from the store and from
  // this server's memory. Pass the same owner as registerToken (the signed-in
  // person), because tokens are kept under the email when there is one.
  async clear(owner) {
    const handle = ownerHandle(owner);
    if (!handle) return false;
    this._mem.delete(handle);
    const store = this._docStore();
    if (store) {
      await store.commitOperations([
        { type: "delete", collection: COLLECTION, id: handle },
      ]);
    }
    return true;
  }

  async _getTokens(handle) {
    const store = this._docStore();
    if (!store) return this._mem.get(handle) || [];
    try {
      const row = await store.get(COLLECTION, handle);
      // No document means no tokens, so a server that still holds a copy in
      // memory sends nothing after clear() ran on another server.
      if (!row) return [];
      const data = row.data || row;
      if (Array.isArray(data?.tokens)) return data.tokens;
    } catch {}
    return this._mem.get(handle) || [];
  }

  async notifyUser(recipientHandleOrEmail, { title, body, isCall = false } = {}) {
    const handle = userHandleFor(recipientHandleOrEmail);
    if (!handle) return { sent: 0 };
    const tokens = await this._getTokens(handle);
    if (!tokens.length) return { sent: 0 };
    const accessToken = await this._getToken();
    if (!accessToken) return { sent: 0 };

    let sent = 0;
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/messages:send`;
    for (const token of tokens) {
      try {
        const res = await this._fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token,
              notification: {
                title: String(title || "NovariumAI").slice(0, 80),
                body: String(body || "").slice(0, 180),
              },
              webpush: {
                headers: { Urgency: isCall ? "high" : "normal" },
                fcm_options: { link: "https://novariumai.com/" },
              },
              data: { isCall: isCall ? "1" : "0" },
            },
          }),
        });
        if (res.ok) sent += 1;
      } catch {}
    }
    return { sent };
  }
}

let singleton = null;
export function getPushNotificationService() {
  if (!singleton) singleton = new PushNotificationService();
  return singleton;
}
