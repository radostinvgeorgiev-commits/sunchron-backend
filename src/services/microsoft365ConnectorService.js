import crypto from "node:crypto";
import {
  resolveFirestoreDatabaseId,
  resolveFirestoreProjectId,
  resolvePersistenceBackend,
} from "../config/memoryBackend.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { logSafeError } from "../utils/safeLogging.js";

const SCOPES_READ = Object.freeze([
  "openid",
  "profile",
  "offline_access",
  "https://graph.microsoft.com/User.Read",
  "https://graph.microsoft.com/Mail.Read",
  "https://graph.microsoft.com/Calendars.Read",
  "https://graph.microsoft.com/Files.Read",
]);

const SCOPES_WRITE = Object.freeze([
  "https://graph.microsoft.com/Mail.Send",
  "https://graph.microsoft.com/Calendars.ReadWrite",
  "https://graph.microsoft.com/Files.ReadWrite",
]);

const DEFAULT_REDIRECT_URI = "https://novariumai.com/api/m365/callback";
const DEFAULT_SESSION_COLLECTION = "synchron-m365-sessions-v1";
const MICROSOFT_AUTH_ORIGIN = "https://login.microsoftonline.com";
const MICROSOFT_GRAPH_ORIGIN = "https://graph.microsoft.com";
const sessions = new Map();
const refreshing = new Map();
let firestoreSessionStore = null;
let firestoreSessionConfiguration = null;
let firestoreSessionStoreOverride = null;

export class M365ConnectorError extends Error {
  constructor(message, status = 502, code = "M365_CONNECTOR_ERROR") {
    super(message);
    this.name = "M365ConnectorError";
    this.status = status;
    this.code = code;
  }
}

function cleanTenant(value) {
  const tenant = String(value || "common").trim();
  return /^[A-Za-z0-9._-]{1,120}$/u.test(tenant) ? tenant : "common";
}

function cleanCollection(value) {
  const collection = String(value || DEFAULT_SESSION_COLLECTION).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(collection)) {
    throw new M365ConnectorError(
      "Невалидна Firestore M365 session collection.",
      503,
      "M365_SESSION_STORAGE_UNAVAILABLE",
    );
  }
  return collection;
}

export function resolveM365RedirectUri(value = process.env.MS_REDIRECT_URI) {
  const candidate = String(value || "").trim();
  if (!candidate) return DEFAULT_REDIRECT_URI;
  try {
    const url = new URL(candidate);
    if (!["https:", "http:"].includes(url.protocol)) return DEFAULT_REDIRECT_URI;
    return candidate;
  } catch {
    return DEFAULT_REDIRECT_URI;
  }
}

function createStoreForCollection(collection, env) {
  const store = createFirestoreDocumentStore({ env });
  return Object.freeze({
    async get(id) {
      return store.get(collection, id);
    },
    async set(id, payload) {
      return store.set(collection, id, payload);
    },
    async delete(id) {
      return store.delete(collection, id);
    },
  });
}

function getFirestoreSessionStore(env = process.env) {
  if (firestoreSessionStoreOverride) return firestoreSessionStoreOverride;
  const collection = cleanCollection(env.FIRESTORE_M365_SESSION_COLLECTION);
  const configuration = [
    resolveFirestoreProjectId(env),
    resolveFirestoreDatabaseId(env),
    collection,
  ].join("\0");
  if (
    !firestoreSessionStore ||
    firestoreSessionConfiguration !== configuration
  ) {
    firestoreSessionStore = createStoreForCollection(collection, env);
    firestoreSessionConfiguration = configuration;
  }
  return firestoreSessionStore;
}

function sessionEncryptionKey(env = process.env) {
  const secret =
    env.MS_SESSION_ENCRYPTION_KEY ||
    env.MS_CLIENT_SECRET ||
    env.M365_CLIENT_SECRET;
  return secret ? crypto.createHash("sha256").update(secret).digest() : null;
}

function isExpired(expiresAt) {
  if (expiresAt === null || expiresAt === undefined) return false;
  const timestamp = Number(expiresAt);
  return !Number.isFinite(timestamp) || Date.now() >= timestamp;
}

function needsRefresh(expiresAt) {
  if (expiresAt === null || expiresAt === undefined) return false;
  const timestamp = Number(expiresAt);
  return !Number.isFinite(timestamp) || Date.now() >= timestamp - 60_000;
}

function persistableSession(session) {
  return {
    ownerId: session.ownerId,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken || "",
    expiresAt: session.expiresAt ?? null,
    refreshTokenExpiresAt: session.refreshTokenExpiresAt ?? null,
    tokenType: session.tokenType || "Bearer",
    scope: session.scope || "",
    account: session.account || null,
    createdAt: session.createdAt || Date.now(),
    updatedAt: new Date().toISOString(),
  };
}

function cleanOwnerId(ownerId) {
  const clean = String(ownerId || "").trim();
  if (!clean) {
    throw new M365ConnectorError(
      "Липсва собственик на M365 сесията.",
      401,
      "M365_OWNER_REQUIRED",
    );
  }
  return clean;
}

function tokenEndpoint(tenant) {
  return `${MICROSOFT_AUTH_ORIGIN}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
}

async function persistSession(id, session, env = process.env) {
  if (resolvePersistenceBackend(env) !== "firestore") return false;
  await getFirestoreSessionStore(env).set(id, encryptM365Session(session, env));
  return true;
}

async function loadSession(id, env = process.env) {
  if (!id) return null;
  const cached = sessions.get(id);
  if (cached) return cached;
  if (resolvePersistenceBackend(env) !== "firestore") return null;
  try {
    const payload = await getFirestoreSessionStore(env).get(id);
    if (!payload) return null;
    const session = decryptM365Session(payload, env);
    sessions.set(id, session);
    return session;
  } catch (error) {
    const status =
      error?.statusCode || error?.meta?.statusCode || error?.upstreamStatus;
    if (status !== 404) logSafeError("[M365 session] Restore failure", error);
    return null;
  }
}

function requiresPersistentM365Sessions(env = process.env) {
  return (
    String(env.NODE_ENV || "")
      .trim()
      .toLowerCase() === "production"
  );
}

export function setFirestoreM365SessionStoreForTests(store) {
  firestoreSessionStoreOverride = store || null;
  firestoreSessionStore = null;
  firestoreSessionConfiguration = null;
}

export function resetM365SessionsForTests() {
  sessions.clear();
  refreshing.clear();
}

export function createM365Nonce() {
  return crypto.randomBytes(32).toString("base64url");
}

export function parseM365Cookies(header = "") {
  return Object.fromEntries(
    String(header || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return index < 0
          ? [part, ""]
          : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

export function getM365Config(env = process.env) {
  const clientId = String(env.MS_CLIENT_ID || "").trim();
  const clientSecret = String(
    env.MS_CLIENT_SECRET || env.M365_CLIENT_SECRET || "",
  ).trim();
  const tenant = cleanTenant(env.MS_TENANT_ID);
  const redirectUri = resolveM365RedirectUri(env.MS_REDIRECT_URI);
  const authority = `${MICROSOFT_AUTH_ORIGIN}/${tenant}`;

  if (!clientId || !clientSecret) {
    return {
      enabled: false,
      reason: "MS_CLIENT_ID/MS_CLIENT_SECRET missing",
      failClosed: true,
    };
  }

  return {
    enabled: true,
    clientId,
    clientSecret,
    tenant,
    redirectUri,
    authority,
    tokenEndpoint: tokenEndpoint(tenant),
    scopesRead: [...SCOPES_READ],
    scopesWrite: [...SCOPES_WRITE],
  };
}

export function isM365Configured(env = process.env) {
  return Boolean(getM365Config(env).enabled);
}

export function buildM365AuthUrl(config = getM365Config(), state = "") {
  if (!config?.enabled) {
    throw new M365ConnectorError(
      "M365 connector is not configured",
      503,
      "M365_NOT_CONFIGURED",
    );
  }
  const nonce = state || createM365Nonce();
  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    response_mode: "query",
    scope: config.scopesRead.join(" "),
    state: nonce,
  });
  return `${config.authority}/oauth2/v2.0/authorize?${params.toString()}`;
}

export async function exchangeM365Code(
  code,
  { fetchImpl = fetch, env = process.env } = {},
) {
  const cfg = getM365Config(env);
  if (!cfg.enabled) {
    throw new M365ConnectorError(
      "Microsoft 365 връзката не е конфигурирана.",
      503,
      "M365_NOT_CONFIGURED",
    );
  }
  const response = await fetchImpl(cfg.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: "authorization_code",
      code: String(code || ""),
      redirect_uri: cfg.redirectUri,
    }),
  });
  const payload = await response.json();
  if (!response.ok || !payload?.access_token) {
    throw new M365ConnectorError(
      "Microsoft 365 не разреши връзката. Опитай отново.",
      502,
      "M365_TOKEN_EXCHANGE_FAILED",
    );
  }
  return payload;
}

async function refreshM365Session(
  session,
  { fetchImpl = fetch, env = process.env } = {},
) {
  const cfg = getM365Config(env);
  if (!cfg.enabled || !session?.refreshToken || isExpired(session.refreshTokenExpiresAt)) {
    return session;
  }

  const response = await fetchImpl(cfg.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
      redirect_uri: cfg.redirectUri,
      scope: cfg.scopesRead.join(" "),
    }),
  });
  const payload = await response.json();
  if (!response.ok || !payload?.access_token) {
    throw new M365ConnectorError(
      "Microsoft 365 токенът изтече и не можа да се поднови.",
      401,
      "M365_REFRESH_FAILED",
    );
  }
  return persistableSession({
    ...session,
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || session.refreshToken,
    expiresAt: payload.expires_in
      ? Date.now() + Number(payload.expires_in) * 1000
      : session.expiresAt,
    refreshTokenExpiresAt: payload.refresh_token_expires_in
      ? Date.now() + Number(payload.refresh_token_expires_in) * 1000
      : session.refreshTokenExpiresAt,
    scope: payload.scope || session.scope,
    tokenType: payload.token_type || session.tokenType,
  });
}

async function m365GraphRequest(
  accessToken,
  path,
  { fetchImpl = fetch, query = {} } = {},
) {
  const url = new URL(path, MICROSOFT_GRAPH_ORIGIN);
  for (const [name, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(name, String(value));
    }
  }
  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new M365ConnectorError(
      "Microsoft Graph заявката е неуспешна.",
      response.status || 502,
      "M365_GRAPH_FAILED",
    );
  }
  return payload;
}

async function readM365Profile(accessToken, fetchImpl = fetch) {
  const profile = await m365GraphRequest(accessToken, "/v1.0/me", {
    fetchImpl,
    query: { $select: "id,displayName,userPrincipalName" },
  });
  return {
    id: profile.id || null,
    displayName: profile.displayName || null,
    userPrincipalName: profile.userPrincipalName || null,
  };
}

export function encryptM365Session(session, env = process.env) {
  const key = sessionEncryptionKey(env);
  if (!key) {
    throw new M365ConnectorError(
      "Липсва ключ за защита на M365 сесията.",
      503,
      "M365_SESSION_KEY_MISSING",
    );
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(session), "utf8"),
    cipher.final(),
  ]);
  return {
    version: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: encrypted.toString("base64"),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptM365Session(payload, env = process.env) {
  const key = sessionEncryptionKey(env);
  if (!key || payload?.version !== 1) {
    throw new M365ConnectorError(
      "M365 сесията не може да бъде възстановена.",
      401,
      "M365_SESSION_INVALID",
    );
  }
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(payload.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.data, "base64")),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString("utf8"));
  } catch {
    throw new M365ConnectorError(
      "M365 сесията не може да бъде възстановена.",
      401,
      "M365_SESSION_INVALID",
    );
  }
}

export async function createM365Session(
  tokens,
  { ownerId, env = process.env, fetchImpl = fetch } = {},
) {
  const normalizedOwnerId = cleanOwnerId(ownerId);
  const accessToken = String(tokens?.access_token || "");
  if (!accessToken) {
    throw new M365ConnectorError(
      "Липсва достъп до Microsoft 365.",
      502,
      "M365_TOKEN_EXCHANGE_FAILED",
    );
  }
  const account = await readM365Profile(accessToken, fetchImpl);
  const id = createM365Nonce();
  const session = persistableSession({
    ownerId: normalizedOwnerId,
    accessToken,
    refreshToken: tokens.refresh_token || "",
    expiresAt: tokens.expires_in
      ? Date.now() + Number(tokens.expires_in) * 1000
      : null,
    refreshTokenExpiresAt: tokens.refresh_token_expires_in
      ? Date.now() + Number(tokens.refresh_token_expires_in) * 1000
      : null,
    tokenType: tokens.token_type || "Bearer",
    scope: String(tokens.scope || ""),
    account,
    createdAt: Date.now(),
  });
  try {
    const persisted = await persistSession(id, session, env);
    if (!persisted && requiresPersistentM365Sessions(env)) {
      throw new M365ConnectorError(
        "M365 OAuth session storage не е конфигурирано.",
        503,
        "M365_SESSION_PERSISTENCE_FAILED",
      );
    }
  } catch (error) {
    sessions.delete(id);
    logSafeError("[M365 session] Persistence failure", error);
    throw new M365ConnectorError(
      "Microsoft 365 връзката не можа да бъде запазена защитено.",
      503,
      "M365_SESSION_PERSISTENCE_FAILED",
    );
  }
  sessions.set(id, session);
  return { id, account: session.account };
}

export async function getM365Session(
  id,
  { ownerId, env = process.env, fetchImpl = fetch } = {},
) {
  const session = await loadSession(id, env);
  if (!session) return null;
  if (ownerId && session.ownerId !== cleanOwnerId(ownerId)) return null;

  if (!needsRefresh(session.expiresAt) || !session.refreshToken) return session;

  if (!refreshing.has(id)) {
    refreshing.set(
      id,
      refreshM365Session(session, { fetchImpl, env })
        .then(async (refreshed) => {
          sessions.set(id, refreshed);
          await persistSession(id, refreshed, env);
          return refreshed;
        })
        .finally(() => refreshing.delete(id)),
    );
  }
  return refreshing.get(id);
}

export async function hasM365Session(
  id,
  { ownerId, env = process.env, fetchImpl = fetch } = {},
) {
  const session = await getM365Session(id, { ownerId, env, fetchImpl });
  return Boolean(
    session &&
      typeof session.accessToken === "string" &&
      session.accessToken.trim() &&
      !isExpired(session.expiresAt),
  );
}

export async function sessionBelongsToOwner(
  id,
  ownerId,
  options = {},
) {
  const session = await getM365Session(id, { ...options, ownerId });
  return Boolean(session && session.ownerId === cleanOwnerId(ownerId));
}

export async function disconnectM365Session(
  id,
  { ownerId, env = process.env } = {},
) {
  if (!id) return false;
  const session = await loadSession(id, env);
  if (!session) return false;
  if (ownerId && session.ownerId !== cleanOwnerId(ownerId)) return false;
  sessions.delete(id);
  if (resolvePersistenceBackend(env) !== "firestore") return true;
  try {
    await getFirestoreSessionStore(env).delete(id);
  } catch (error) {
    const status =
      error?.statusCode || error?.status || error?.upstreamStatus;
    if (![404, 410].includes(Number(status))) throw error;
  }
  return true;
}

async function getValidSessionForGraph(
  id,
  { ownerId, env = process.env, fetchImpl = fetch } = {},
) {
  const session = await getM365Session(id, { ownerId, env, fetchImpl });
  if (!session || !session.accessToken) {
    throw new M365ConnectorError(
      "Microsoft 365 не е свързан.",
      401,
      "M365_NOT_CONNECTED",
    );
  }
  if (isExpired(session.expiresAt)) {
    throw new M365ConnectorError(
      "Microsoft 365 връзката е изтекла. Свържи отново.",
      401,
      "M365_RECONNECT_REQUIRED",
    );
  }
  return session;
}

function normalizePositiveInt(value, fallback, max = 50) {
  const parsed = Number.parseInt(String(value || ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, 1), max);
}

export async function listM365Messages(
  sessionId,
  limit = 10,
  options = {},
) {
  const session = await getValidSessionForGraph(sessionId, options);
  const payload = await m365GraphRequest(session.accessToken, "/v1.0/me/messages", {
    fetchImpl: options.fetchImpl,
    query: {
      $top: normalizePositiveInt(limit, 10),
      $select: "id,subject,receivedDateTime,from,isRead,webLink",
      $orderby: "receivedDateTime desc",
    },
  });
  return (payload.value || []).map((item) => ({
    id: item.id || null,
    subject: item.subject || "",
    receivedAt: item.receivedDateTime || null,
    from: item.from?.emailAddress?.address || null,
    isRead: Boolean(item.isRead),
    webLink: item.webLink || null,
  }));
}

export async function listM365CalendarEvents(
  sessionId,
  limit = 10,
  options = {},
) {
  const session = await getValidSessionForGraph(sessionId, options);
  const payload = await m365GraphRequest(session.accessToken, "/v1.0/me/events", {
    fetchImpl: options.fetchImpl,
    query: {
      $top: normalizePositiveInt(limit, 10),
      $select: "id,subject,start,end,webLink",
      $orderby: "start/dateTime asc",
    },
  });
  return (payload.value || []).map((item) => ({
    id: item.id || null,
    subject: item.subject || "",
    start: item.start?.dateTime || null,
    end: item.end?.dateTime || null,
    webLink: item.webLink || null,
  }));
}

export async function listM365DriveFiles(
  sessionId,
  limit = 10,
  options = {},
) {
  const session = await getValidSessionForGraph(sessionId, options);
  const payload = await m365GraphRequest(
    session.accessToken,
    "/v1.0/me/drive/root/children",
    {
      fetchImpl: options.fetchImpl,
      query: {
        $top: normalizePositiveInt(limit, 10),
        $select: "id,name,size,webUrl,lastModifiedDateTime,file,folder",
      },
    },
  );
  return (payload.value || []).map((item) => ({
    id: item.id || null,
    name: item.name || "",
    size: Number(item.size || 0),
    webUrl: item.webUrl || null,
    modifiedAt: item.lastModifiedDateTime || null,
    kind: item.folder ? "folder" : item.file ? "file" : "item",
  }));
}

export function evaluateM365Action(actionKind) {
  const readActions = ["read-mail", "read-calendar", "read-files", "list"];
  const writeActions = ["send-mail", "create-event", "write-file", "delete"];

  if (readActions.includes(actionKind)) return "allow";
  if (writeActions.includes(actionKind)) return "confirm";
  return "confirm";
}
