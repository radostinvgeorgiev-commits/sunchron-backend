// Each account's own connection to the Make MCP server: the standard MCP
// authorization (discovery, dynamic client registration, PKCE), with only the
// right to run scenarios. Tokens are stored encrypted and bound to the account.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { isFirestoreWriteConflict } from "./firestoreMcpOAuthStore.js";
import { MAKE_MCP_URL, MakeMcpError } from "./makeMcpClient.js";

export const MAKE_CONNECTION_COLLECTION = "synchron-make-connections-v1";
export const MAKE_RUN_SCOPE = "scenarios:run";
const DEFAULT_REDIRECT_URI = "https://cloudaicore.com/api/make/callback";
const PENDING_MS = 10 * 60_000;

export function makeConfigurationProblem(env = process.env) {
  const missing = [
    [env.MAKE_MCP_ENABLED === "true", "MAKE_MCP_ENABLED"],
    [/^[A-Za-z0-9_-]{1,120}$/u.test(String(env.MAKE_MCP_SCENARIO_TOOL || "")), "MAKE_MCP_SCENARIO_TOOL"],
    [String(env.MAKE_MCP_TOKEN_KEY || "").length >= 32, "MAKE_MCP_TOKEN_KEY"],
  ]
    .filter(([right]) => !right)
    .map(([, name]) => name);
  return missing.length
    ? `Make не е пускан. В настройките на сървъра липсва: ${missing.join(", ")}.`
    : "";
}

function requireConfiguration(env) {
  const problem = makeConfigurationProblem(env);
  if (problem) throw new MakeMcpError(problem, 503, "MAKE_MCP_NOT_CONFIGURED", { definite: true });
}

const failure = (message, code, status = 502) =>
  new MakeMcpError(message, status, code, { definite: true });

const connectionId = (ownerId) =>
  createHash("sha256").update(`make-connection-v1\0${ownerId}`).digest("hex");

const encryptionKey = (env) =>
  createHash("sha256").update(`make-mcp-v1\0${env.MAKE_MCP_TOKEN_KEY}`).digest();

function seal(env, ownerId, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(env), iv);
  cipher.setAAD(Buffer.from(ownerId));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
}

function unseal(env, ownerId, sealed) {
  try {
    const [iv, tag, body] = String(sealed).split(".").map((part) => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(env), iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(ownerId));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString());
  } catch {
    throw failure("Записаната Make връзка не се чете. Свържи Make отново.", "MAKE_MCP_NOT_CONNECTED", 409);
  }
}

// Every address Make announces must stay on Make, over HTTPS.
function makeAddress(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (
    url?.protocol !== "https:" ||
    url.username ||
    (url.hostname !== "make.com" && !url.hostname.endsWith(".make.com"))
  ) {
    throw failure("Make обяви неочакван адрес за вход.", "MAKE_MCP_DISCOVERY_FAILED");
  }
  return url;
}

async function json(fetchImpl, url, options, code, message) {
  try {
    const response = await fetchImpl(String(url), {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      ...options,
    });
    const body = await response.json();
    if (response.ok && body && typeof body === "object") return body;
  } catch {
    // Reported below without the upstream text.
  }
  throw failure(message, code);
}

async function discover(fetchImpl) {
  const lost = ["MAKE_MCP_DISCOVERY_FAILED", "Входът в Make не можа да бъде проверен."];
  const resource = await json(
    fetchImpl,
    `${MAKE_MCP_URL}/.well-known/oauth-protected-resource`,
    {},
    ...lost,
  );
  const issuer = makeAddress(resource.authorization_servers?.[0]);
  const path = issuer.pathname.replace(/\/$/u, "");
  const server = await json(
    fetchImpl,
    `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
    {},
    ...lost,
  );
  if (
    !server.registration_endpoint ||
    !server.code_challenge_methods_supported?.includes("S256") ||
    (server.scopes_supported && !server.scopes_supported.includes(MAKE_RUN_SCOPE))
  ) {
    throw failure(
      "Make не предлага нужния вход (регистрация на клиент, PKCE и право само за пускане на сценарии). Нищо не е свързано.",
      "MAKE_MCP_OAUTH_UNSUPPORTED",
    );
  }
  return {
    authorization: makeAddress(server.authorization_endpoint),
    token: makeAddress(server.token_endpoint),
    registration: makeAddress(server.registration_endpoint),
  };
}

function openConnections(env, documentStore) {
  const db = documentStore || createFirestoreDocumentStore({ env });
  return {
    read: (ownerId) =>
      db.get(MAKE_CONNECTION_COLLECTION, connectionId(ownerId), { includeMetadata: true }),
    write: (ownerId, data, options) =>
      db.set(MAKE_CONNECTION_COLLECTION, connectionId(ownerId), data, options),
    remove: (ownerId) => db.delete(MAKE_CONNECTION_COLLECTION, connectionId(ownerId)),
  };
}

export async function startMakeConnection(
  ownerId,
  { env = process.env, fetchImpl = fetch, documentStore, now = Date.now } = {},
) {
  requireConfiguration(env);
  const redirectUri = env.MAKE_MCP_REDIRECT_URI || DEFAULT_REDIRECT_URI;
  const endpoints = await discover(fetchImpl);
  const client = await json(
    fetchImpl,
    endpoints.registration,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "NovariumAI",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: MAKE_RUN_SCOPE,
      }),
    },
    "MAKE_MCP_REGISTRATION_FAILED",
    "Make не прие регистрацията на NovariumAI.",
  );
  if (typeof client.client_id !== "string" || !client.client_id) {
    throw failure("Make не прие регистрацията на NovariumAI.", "MAKE_MCP_REGISTRATION_FAILED");
  }
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const connections = openConnections(env, documentStore);
  const current = await connections.read(ownerId);
  await connections.write(ownerId, {
    ...(current?.data.session ? { session: current.data.session } : {}),
    pending: seal(env, ownerId, {
      state,
      verifier,
      clientId: client.client_id,
      redirectUri,
      tokenEndpoint: String(endpoints.token),
      expiresAt: now() + PENDING_MS,
    }),
  }, current ? { updateTime: current.updateTime } : { createOnly: true });
  const url = new URL(endpoints.authorization);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    scope: MAKE_RUN_SCOPE,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: MAKE_MCP_URL,
  }))
    url.searchParams.set(key, value);
  return String(url);
}

async function requestTokens(fetchImpl, endpoint, form, now) {
  const body = await json(
    fetchImpl,
    makeAddress(endpoint),
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...form, resource: MAKE_MCP_URL }),
    },
    "MAKE_MCP_TOKEN_FAILED",
    "Make не даде достъп. Свържи Make отново.",
  );
  // More rights than asked for are refused, not stored.
  const scopes = String(body.scope || MAKE_RUN_SCOPE).split(/\s+/u).filter(Boolean);
  if (
    typeof body.access_token !== "string" ||
    !body.access_token ||
    scopes.some((scope) => scope !== MAKE_RUN_SCOPE && scope !== "offline_access")
  ) {
    throw failure("Make даде друг достъп, а не само пускане на сценарии. Не го пазя.", "MAKE_MCP_TOKEN_FAILED");
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : "",
    expiresAt: now() + Math.max(Number(body.expires_in) || 3600, 0) * 1000,
  };
}

export async function finishMakeConnection(
  ownerId,
  { code, state } = {},
  { env = process.env, fetchImpl = fetch, documentStore, now = Date.now } = {},
) {
  requireConfiguration(env);
  const connections = openConnections(env, documentStore);
  const row = await connections.read(ownerId);
  const pending = row?.data.pending ? unseal(env, ownerId, row.data.pending) : null;
  if (!code || !state || pending?.state !== state || pending.expiresAt < now()) {
    throw failure("Невалидно или изтекло потвърждение от Make.", "MAKE_MCP_STATE_INVALID", 400);
  }
  // Used once: a second return with the same state finds nothing.
  const { pending: _used, ...rest } = row.data;
  const exchangeId = randomBytes(24).toString("base64url");
  const stale = () => failure("Връзката с Make е променена. Това потвърждение вече не важи.", "MAKE_MCP_STATE_INVALID", 409);
  const replace = async (data, updateTime) => {
    if (!updateTime) throw stale();
    try {
      await connections.write(ownerId, data, { updateTime });
    } catch (error) {
      if (isFirestoreWriteConflict(error)) throw stale();
      throw error;
    }
  };
  await replace({ ...rest, exchangeId }, row.updateTime);
  // Pin the consumed attempt before network I/O. Never adopt a later version.
  const claim = await connections.read(ownerId);
  if (claim?.data.exchangeId !== exchangeId || !claim.updateTime) throw stale();
  const tokens = await requestTokens(
    fetchImpl,
    pending.tokenEndpoint,
    {
      grant_type: "authorization_code",
      code: String(code),
      redirect_uri: pending.redirectUri,
      client_id: pending.clientId,
      code_verifier: pending.verifier,
    },
    now,
  );
  await replace({
    session: seal(env, ownerId, {
      ...tokens,
      clientId: pending.clientId,
      tokenEndpoint: pending.tokenEndpoint,
    }),
  }, claim.updateTime);
}

export async function getMakeAccessToken(
  ownerId,
  { env = process.env, fetchImpl = fetch, documentStore, now = Date.now } = {},
) {
  requireConfiguration(env);
  const connections = openConnections(env, documentStore);
  const row = await connections.read(ownerId);
  if (!row?.data.session) {
    throw failure("Make не е свързан. Отвори /api/make/connect и разреши достъпа.", "MAKE_MCP_NOT_CONNECTED", 409);
  }
  const session = unseal(env, ownerId, row.data.session);
  if (session.expiresAt - 60_000 > now()) return session.accessToken;
  if (!session.refreshToken) {
    throw failure("Достъпът до Make е изтекъл. Свържи Make отново.", "MAKE_MCP_NOT_CONNECTED", 409);
  }
  const tokens = await requestTokens(
    fetchImpl,
    session.tokenEndpoint,
    { grant_type: "refresh_token", refresh_token: session.refreshToken, client_id: session.clientId },
    now,
  );
  await connections.write(
    ownerId,
    {
      ...row.data,
      session: seal(env, ownerId, {
        ...session,
        ...tokens,
        refreshToken: tokens.refreshToken || session.refreshToken,
      }),
    },
    { updateTime: row.updateTime },
  );
  return tokens.accessToken;
}

export async function getMakeConnectionStatus(ownerId, { env = process.env, documentStore } = {}) {
  const configured = !makeConfigurationProblem(env);
  const row = configured ? await openConnections(env, documentStore).read(ownerId) : null;
  return { configured, connected: Boolean(row?.data.session) };
}

// Forgets the tokens here. The right itself is withdrawn in the Make profile.
export async function disconnectMake(ownerId, { env = process.env, documentStore } = {}) {
  await openConnections(env, documentStore).remove(ownerId);
}
