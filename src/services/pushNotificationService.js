import { createHash } from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { userHandleFor } from "./directMessageService.js";

const LEGACY = "synchron-push-tokens-v1";
export const PUSH_ACCOUNTS = "synchron-push-accounts-v2";
export const PUSH_DEVICES = "synchron-push-devices-v2";
const PROJECT_ID =
  process.env.GOOGLE_CLOUD_PROJECT || "handy-boulevard-479120-q9";
const MAX_DEVICES = 5;
const MAX_ALIASES = 4;
const aliasId = (handle) => "handle:" + handle;
const MAX_ATTEMPTS = 4;
export const PUSH_CONSENT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const handleFor = (owner) =>
  userHandleFor(
    typeof owner === "string"
      ? owner
      : owner?.email || owner?.memoryOwnerId || owner?.id,
  );
const ownerKey = (owner) =>
  typeof owner?.memoryOwnerId === "string" && owner.memoryOwnerId
    ? hash(owner.memoryOwnerId)
    : "";
const validDevice = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{16,80}$/u.test(value);
export const PUSH_DEVICE_COOKIE = "novarium_push_device";
export function pushDeviceCookie(req) {
  const match = String(req.headers.cookie || "").match(
    /(?:^|;\s*)novarium_push_device=([a-f0-9]{64})\.([a-zA-Z0-9_-]{16,80})(?:;|$)/u,
  );
  return match ? { account: match[1], deviceId: match[2] } : null;
}
export function pushDeviceCookieValue(owner, deviceId) {
  const key = ownerKey(owner);
  return key && validDevice(deviceId) ? `${key}.${deviceId}` : null;
}
export async function revokePushOnLogout(
  req,
  res,
  { resolveIdentity, service = getPushNotificationService } = {},
) {
  const binding = pushDeviceCookie(req);
  if (!binding) return null;
  try {
    if (!pushDeviceMutation(req)) return false;
    const owner = await resolveIdentity(req, res);
    // A changed account in another tab must not retire the previous
    // account's cookie while leaving its enrollment active.
    if (!owner || ownerKey(owner) !== binding.account) return false;
    return (
      (await service().revokeDevice(owner, binding.deviceId)).revoked === true
    );
  } catch {
    return false;
  }
}
export function pushDeviceMutation(req) {
  if (
    !req.secure ||
    !req.is("application/json") ||
    ["cross-site", "same-site"].includes(req.get("Sec-Fetch-Site"))
  )
    return false;
  try {
    const origin = req.get("Origin");
    return Boolean(
      origin &&
      new URL(origin).origin === origin &&
      origin === new URL(`https://${req.get("Host")}`).origin,
    );
  } catch {
    return false;
  }
}
const conflict = (error) =>
  ["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION", "NOT_FOUND"].includes(
    error?.upstreamErrorStatus,
  );
const fail = (status, code) => Object.assign(new Error(code), { status, code });
const precondition = (record) => {
  if (!record) return { createOnly: true };
  if (
    typeof record.updateTime !== "string" ||
    !Number.isFinite(Date.parse(record.updateTime))
  )
    throw fail(503, "PUSH_STORE_INVALID");
  return { updateTime: record.updateTime };
};
function accountState(record, key) {
  if (!record) return { devices: {}, handles: [] };
  const { devices, handles, ownerKey: storedKey } = record.data || {};
  if (
    storedKey !== key ||
    !key ||
    !devices ||
    typeof devices !== "object" ||
    Array.isArray(devices) ||
    Object.keys(devices).length > MAX_DEVICES ||
    Object.entries(devices).some(
      ([id, token]) => !validDevice(id) || !/^[a-f0-9]{64}$/u.test(token),
    ) ||
    !Array.isArray(handles) ||
    handles.length > MAX_ALIASES ||
    new Set(handles).size !== handles.length ||
    handles.some(
      (handle) =>
        typeof handle !== "string" || !/^u_[a-f0-9]{12}$/u.test(handle),
    )
  )
    throw fail(503, "PUSH_STORE_INVALID");
  return { devices, handles };
}
const validKey = (key) =>
  typeof key === "string" && /^[a-f0-9]{64}$/u.test(key);
function tokenBound(row, key, deviceId, id) {
  const d = row?.data;
  return Boolean(
    d &&
    d.ownerKey === key &&
    d.deviceId === deviceId &&
    d.provider === "fcm" &&
    d.consent === true &&
    typeof d.token === "string" &&
    hash(d.token) === id,
  );
}
function aliasBound(row, key, handle) {
  return Boolean(row?.data?.ownerKey === key && row.data.handle === handle);
}
async function getGoogleAccessToken(signal) {
  try {
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal,
      },
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.access_token || null;
  } catch {
    return null;
  }
}

export class PushNotificationService {
  constructor({
    store = null,
    fetchImpl = globalThis.fetch,
    getToken = getGoogleAccessToken,
    timeoutMs = 4000,
  } = {}) {
    this._store = store;
    this._fetch = fetchImpl;
    this._getToken = getToken;
    this._timeoutMs = timeoutMs;
  }

  _docStore() {
    // No volatile fallback: a failed consent/read can never be treated as active.
    return (this._store ||= createFirestoreDocumentStore());
  }

  async registerToken(owner, input) {
    const handle = handleFor(owner),
      key = ownerKey(owner);
    if (
      !handle ||
      !key ||
      !input ||
      typeof input !== "object" ||
      input.consent !== true ||
      input.provider !== "fcm" ||
      !validDevice(input.deviceId) ||
      typeof input.token !== "string" ||
      !/^[A-Za-z0-9_:.\-]{1,512}$/u.test(input.token)
    )
      throw fail(400, "PUSH_INVALID_OPT_IN");
    const { deviceId, token } = input,
      id = hash(token),
      store = this._docStore();
    {
      const [account, alias, existing] = await Promise.all([
        store.get(PUSH_ACCOUNTS, key, { includeMetadata: true }),
        store.get(PUSH_ACCOUNTS, aliasId(handle), { includeMetadata: true }),
        store.get(PUSH_DEVICES, id, { includeMetadata: true }),
      ]);
      if (account?.data?.deleted || (alias && !aliasBound(alias, key, handle)))
        throw fail(409, "PUSH_ACCOUNT_CONFLICT");
      const { devices, handles } = accountState(account, key);
      if (existing && !tokenBound(existing, key, deviceId, id))
        throw fail(409, "PUSH_DEVICE_CONFLICT");
      if (devices[deviceId] && devices[deviceId] !== id)
        throw fail(409, "PUSH_DEVICE_CONFLICT");
      if (!devices[deviceId] && Object.keys(devices).length >= MAX_DEVICES)
        throw fail(409, "PUSH_DEVICE_LIMIT");
      if (!handles.includes(handle) && handles.length >= MAX_ALIASES)
        throw fail(409, "PUSH_ALIAS_LIMIT");
      const updatedAt = new Date().toISOString(),
        expiresAt = new Date(
          Date.parse(updatedAt) + PUSH_CONSENT_MAX_AGE_MS,
        ).toISOString();
      try {
        await store.commitOperations([
          {
            type: "set",
            collection: PUSH_ACCOUNTS,
            id: key,
            data: {
              ownerKey: key,
              handles: [...new Set([...handles, handle])],
              devices: { ...devices, [deviceId]: id },
              updatedAt,
            },
            ...precondition(account),
          },
          {
            type: "set",
            collection: PUSH_ACCOUNTS,
            id: aliasId(handle),
            data: { ownerKey: key, handle, updatedAt },
            ...precondition(alias),
          },
          {
            type: "set",
            collection: PUSH_DEVICES,
            id,
            data: {
              ownerKey: key,
              deviceId,
              token,
              provider: "fcm",
              consent: true,
              updatedAt,
              expiresAt,
            },
            ...precondition(existing),
          },
        ]);
        return { ok: true, enrolled: true, status: "registered_unverified" };
      } catch (error) {
        if (conflict(error)) throw fail(409, "PUSH_CONSENT_RETRY_REQUIRED");
        throw error;
      }
    }
  }

  async revokeDevice(owner, deviceId, expected = null) {
    const key = ownerKey(owner);
    if (!key || !validDevice(deviceId)) throw fail(400, "PUSH_INVALID_DEVICE");
    return this._revoke(key, deviceId, expected);
  }

  async _revoke(key, deviceId, expected = null) {
    const store = this._docStore();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const account = await store.get(PUSH_ACCOUNTS, key, {
        includeMetadata: true,
      });
      if (account?.data?.deleted) return { revoked: true };
      const { devices, handles } = accountState(account, key),
        id = devices[deviceId];
      if (expected && !id) return { revoked: false };
      const token = id
        ? await store.get(PUSH_DEVICES, id, { includeMetadata: true })
        : null;
      if (
        expected &&
        (id !== expected.id || token?.updateTime !== expected.updateTime)
      )
        return { revoked: false };
      if (token && !tokenBound(token, key, deviceId, id))
        throw fail(503, "PUSH_STORE_INVALID");
      const next = { ...devices };
      delete next[deviceId];
      try {
        await store.commitOperations([
          {
            type: "set",
            collection: PUSH_ACCOUNTS,
            id: key,
            data: {
              ownerKey: key,
              handles,
              devices: next,
              updatedAt: new Date().toISOString(),
            },
            ...precondition(account),
          },
          ...(token
            ? [
                {
                  type: "delete",
                  collection: PUSH_DEVICES,
                  id,
                  ...precondition(token),
                },
              ]
            : []),
        ]);
        return { revoked: true };
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    throw fail(503, "PUSH_STORE_CONFLICT");
  }

  async clear(owner) {
    const handle = handleFor(owner),
      key = ownerKey(owner);
    if (!handle || !key) return false;
    const store = this._docStore();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const account = await store.get(PUSH_ACCOUNTS, key, {
        includeMetadata: true,
      });
      const { devices, handles } = accountState(account, key),
        deletes = [];
      for (const [deviceId, id] of Object.entries(devices)) {
        const token = await store.get(PUSH_DEVICES, id, {
          includeMetadata: true,
        });
        if (!token) continue;
        if (!tokenBound(token, key, deviceId, id))
          throw fail(503, "PUSH_STORE_INVALID");
        deletes.push({
          type: "delete",
          collection: PUSH_DEVICES,
          id,
          ...precondition(token),
        });
      }
      // Only verified registered aliases and current authenticated handle.
      // An unknown historical alias cannot safely be inferred/migrated.
      for (const knownHandle of new Set([...handles, handle])) {
        const alias = await store.get(PUSH_ACCOUNTS, aliasId(knownHandle), {
          includeMetadata: true,
        });
        if (alias) {
          if (!aliasBound(alias, key, knownHandle))
            throw fail(409, "PUSH_ACCOUNT_CONFLICT");
          deletes.push({
            type: "delete",
            collection: PUSH_ACCOUNTS,
            id: aliasId(knownHandle),
            ...precondition(alias),
          });
        }
        deletes.push({ type: "delete", collection: LEGACY, id: knownHandle });
      }
      try {
        // Stable owner tombstone fences any alias enrolled concurrently.
        await store.commitOperations([
          {
            type: "set",
            collection: PUSH_ACCOUNTS,
            id: key,
            data: {
              ownerKey: key,
              handles: [],
              devices: {},
              deleted: true,
              updatedAt: new Date().toISOString(),
            },
            ...precondition(account),
          },
          ...deletes,
        ]);
        return true;
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    throw fail(503, "PUSH_STORE_CONFLICT");
  }

  async notifyUser(recipientHandleOrEmail) {
    const handle = userHandleFor(recipientHandleOrEmail);
    if (!handle) return { sent: 0, status: "no_device" };
    const controller = new AbortController();
    const { signal } = controller;
    let sent = 0,
      timer;
    const work = async () => {
      try {
        const store = this._docStore();
        const alias = await store.get(PUSH_ACCOUNTS, aliasId(handle), {
          includeMetadata: true,
        });
        if (signal.aborted) return { sent, status: "timeout" };
        if (
          !alias ||
          !validKey(alias.data?.ownerKey) ||
          !aliasBound(alias, alias.data.ownerKey, handle)
        )
          return { sent, status: "no_device" };
        const key = alias.data.ownerKey;
        const account = await store.get(PUSH_ACCOUNTS, key, {
          includeMetadata: true,
        });
        if (signal.aborted) return { sent, status: "timeout" };
        if (!account || account.data.deleted)
          return { sent, status: "no_device" };
        const { handles, devices } = accountState(account, key);
        if (!handles.includes(handle) || !Object.keys(devices).length)
          return { sent, status: "no_device" };
        const accessToken = await this._getToken(signal);
        if (signal.aborted) return { sent, status: "timeout" };
        if (!accessToken) return { sent, status: "unavailable" };
        const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/messages:send`;
        const attempts = await Promise.all(
          Object.entries(devices).map(async ([deviceId, id]) => {
            try {
              const row = await store.get(PUSH_DEVICES, id, {
                includeMetadata: true,
              });
              if (
                signal.aborted ||
                !tokenBound(row, key, deviceId, id) ||
                !(Date.parse(row.data.expiresAt) > Date.now())
              )
                return false;
              // Either token snapshot may be delayed. Read the token and
              // alias first; only then obtain the final account authorization
              // version. A completed revoke changes that account snapshot.
              // A revoke after this final read cannot recall an in-flight
              // send; the payload stays generic and has a short TTL.
              const [currentToken, currentAlias] = await Promise.all([
                store.get(PUSH_DEVICES, id, { includeMetadata: true }),
                store.get(PUSH_ACCOUNTS, aliasId(handle), {
                  includeMetadata: true,
                }),
              ]);
              if (
                signal.aborted ||
                !aliasBound(currentAlias, key, handle) ||
                !alias.updateTime ||
                currentAlias.updateTime !== alias.updateTime ||
                !tokenBound(currentToken, key, deviceId, id) ||
                !row.updateTime ||
                currentToken.updateTime !== row.updateTime ||
                !(Date.parse(currentToken.data.expiresAt) > Date.now())
              )
                return false;
              const currentAccount = await store.get(PUSH_ACCOUNTS, key, {
                includeMetadata: true,
              });
              if (
                signal.aborted ||
                !currentAccount ||
                currentAccount.data.deleted ||
                !account.updateTime ||
                currentAccount.updateTime !== account.updateTime ||
                !(Date.parse(currentToken.data.expiresAt) > Date.now())
              )
                return false;
              const current = accountState(currentAccount, key);
              if (
                !current.handles.includes(handle) ||
                current.devices[deviceId] !== id
              )
                return false;
              const data = currentToken.data;
              const res = await this._fetch(url, {
                method: "POST",
                signal,
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  message: {
                    token: data.token,
                    notification: {
                      title: "NovariumAI",
                      body: "Имаш ново известие. Отвори приложението.",
                    },
                    webpush: { headers: { Urgency: "normal", TTL: "60" } },
                    data: { kind: "activity" },
                  },
                }),
              });
              if (res.ok) {
                sent++;
                return true;
              }
              // Delete only a verified registration error, using the exact
              // token-version that failed. A permission/transport error is not revocation.
              if (!signal.aborted && res.status === 404) {
                const error = await res.json().catch(() => null);
                if (
                  !signal.aborted &&
                  error?.error?.details?.some?.(
                    (detail) =>
                      detail?.["@type"] ===
                        "type.googleapis.com/google.firebase.fcm.v1.FcmError" &&
                      detail.errorCode === "UNREGISTERED",
                  )
                )
                  await this._revoke(key, deviceId, {
                    id,
                    updateTime: row.updateTime,
                  });
              }
            } catch {}
            return false;
          }),
        );
        return {
          sent,
          status: signal.aborted
            ? "timeout"
            : attempts.every(Boolean)
              ? "accepted"
              : sent
                ? "partial"
                : "unavailable",
        };
      } catch {
        return { sent, status: "unavailable" };
      }
    };
    try {
      return await Promise.race([
        work(),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve({ sent, status: "timeout" });
          }, this._timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

let singleton = null;
export function getPushNotificationService() {
  return (singleton ||= new PushNotificationService());
}
