import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  isEntraExternalIdConfigured,
  resolveEntraExternalAuthority,
  resolveEntraExternalClientId,
} from "../config/authBackend.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DISCOVERY_TTL_MS = 10 * 60_000;
const STATE_TTL_MS = 10 * 60_000;
const DEFAULT_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "https://graph.microsoft.com/User.Read",
];

function authError(message, code = "ENTRA_EXTERNAL_ID_ERROR", status = 503) {
  const error = new Error(message);
  error.name = "EntraExternalIdError";
  error.code = code;
  error.status = status;
  return error;
}

function cleanAuthority(env) {
  return resolveEntraExternalAuthority(env);
}

function stateKey(env) {
  const secret = String(env.USER_SESSION_ENCRYPTION_KEY || "").trim();
  if (secret.length < 16) {
    throw authError(
      "Защитата на Entra OAuth състоянието не е конфигурирана.",
      "ENTRA_EXTERNAL_ID_STATE_KEY_MISSING",
    );
  }
  return createHash("sha256").update(`entra-oauth:${secret}`).digest();
}

function sealState(payload, env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", stateKey(env), iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function openState(value, env) {
  try {
    const bytes = Buffer.from(String(value || ""), "base64url");
    if (bytes.length < 29) return null;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      stateKey(env),
      bytes.subarray(0, 12),
    );
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString("utf8"),
    );
  } catch {
    return null;
  }
}

function timingSafeStringEqual(left, right) {
  const a = createHash("sha256").update(String(left || "")).digest();
  const b = createHash("sha256").update(String(right || "")).digest();
  return a.equals(b);
}

function sha256Base64Url(value) {
  return createHash("sha256").update(value).digest("base64url");
}

function normalizeUser(claims = {}) {
  const id = String(claims.oid || claims.sub || "").trim();
  const email = String(
    claims.email || claims.preferred_username || claims.upn || "",
  )
    .trim()
    .toLowerCase();
  if (!id) return null;
  return {
    id,
    email,
    displayName: String(claims.name || "").trim(),
    emailVerified: claims.email_verified !== false,
    authProvider: "entra-external-id",
    tenantId: String(claims.tid || ""),
  };
}

function normalizeSession(payload = {}) {
  const idToken = String(payload.id_token || "").trim();
  const accessToken = String(payload.access_token || idToken).trim();
  const refreshToken = String(payload.refresh_token || "").trim();
  if (!idToken || !accessToken || !refreshToken) return null;
  return {
    access_token: accessToken,
    id_token: idToken,
    refresh_token: refreshToken,
    expires_at:
      Math.floor(Date.now() / 1000) +
      Math.max(1, Number(payload.expires_in) || 3600),
    token_type: payload.token_type || "Bearer",
  };
}

export function createEntraExternalIdClient({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  verifyIdToken: verifyOverride,
  metadata: metadataOverride,
} = {}) {
  if (!isEntraExternalIdConfigured(env)) {
    throw authError(
      "Microsoft Entra External ID не е конфигуриран.",
      "ENTRA_EXTERNAL_ID_NOT_CONFIGURED",
    );
  }
  const authority = cleanAuthority(env);
  const clientId = resolveEntraExternalClientId(env);
  const timeoutMs =
    Number.isFinite(Number(env.ENTRA_EXTERNAL_TIMEOUT_MS)) &&
    Number(env.ENTRA_EXTERNAL_TIMEOUT_MS) > 0
      ? Number(env.ENTRA_EXTERNAL_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS;
  let metadataCache = metadataOverride || null;
  let metadataReadAt = metadataOverride ? now() : 0;
  let jwks = null;

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...options, signal: controller.signal });
    } catch (cause) {
      const error = authError(
        "Microsoft Entra External ID временно не отговаря.",
        "ENTRA_EXTERNAL_ID_UNAVAILABLE",
      );
      error.cause = cause;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function discovery() {
    const at = now();
    if (metadataCache && at - metadataReadAt < DISCOVERY_TTL_MS) {
      return metadataCache;
    }
    const response = await request(
      `${authority}/.well-known/openid-configuration`,
      { method: "GET" },
    );
    const metadata = await response.json().catch(() => ({}));
    if (
      !response.ok ||
      typeof metadata.authorization_endpoint !== "string" ||
      typeof metadata.token_endpoint !== "string" ||
      typeof metadata.jwks_uri !== "string" ||
      typeof metadata.issuer !== "string"
    ) {
      throw authError(
        "Microsoft Entra OIDC metadata не е налична.",
        "ENTRA_EXTERNAL_ID_METADATA_INVALID",
      );
    }
    metadataCache = metadata;
    metadataReadAt = at;
    jwks = null;
    return metadata;
  }

  async function verifyIdToken(token) {
    if (verifyOverride) return verifyOverride(token);
    const metadata = await discovery();
    if (!jwks) jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: metadata.issuer,
        audience: clientId,
        algorithms: ["RS256"],
      });
      if (payload.nonce && typeof payload.nonce !== "string") {
        throw new Error("Invalid nonce");
      }
      return payload;
    } catch (cause) {
      const error = authError(
        "Microsoft Entra токенът не можа да бъде потвърден.",
        "ENTRA_EXTERNAL_ID_TOKEN_INVALID",
        401,
      );
      error.cause = cause;
      throw error;
    }
  }

  async function tokenRequest(body, fallbackRefreshToken = "") {
    const metadata = await discovery();
    const response = await request(metadata.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || typeof payload !== "object") {
      throw authError(
        "Microsoft Entra не потвърди входа.",
        "ENTRA_EXTERNAL_ID_TOKEN_REJECTED",
        401,
      );
    }
    const session = normalizeSession({
      ...payload,
      refresh_token: payload.refresh_token || fallbackRefreshToken,
    });
    if (!session) {
      throw authError(
        "Microsoft Entra не върна пълна OAuth сесия.",
        "ENTRA_EXTERNAL_ID_SESSION_INCOMPLETE",
        502,
      );
    }
    const claims = await verifyIdToken(session.id_token);
    const user = normalizeUser(claims);
    if (!user) {
      throw authError(
        "Microsoft Entra не върна валиден потребител.",
        "ENTRA_EXTERNAL_ID_USER_INVALID",
        502,
      );
    }
    return { payload, session, claims, user };
  }

  const unsupported = (message, code) => ({
    data: null,
    error: authError(message, code, 503),
  });

  return Object.freeze({
    provider: "entra-external-id",
    auth: Object.freeze({
      async signInWithPassword() {
        return unsupported(
          "Входът чрез парола е заменен с Microsoft Entra External ID.",
          "ENTRA_EXTERNAL_ID_PASSWORD_UNSUPPORTED",
        );
      },
      async signUp() {
        return unsupported(
          "Регистрацията се извършва през Microsoft.",
          "ENTRA_EXTERNAL_ID_SIGNUP_UNSUPPORTED",
        );
      },
      async createProviderAuthUri({ continueUri, scopes = [] }) {
        try {
          const metadata = await discovery();
          const state = randomBytes(24).toString("base64url");
          const nonce = randomBytes(24).toString("base64url");
          const verifier = randomBytes(48).toString("base64url");
          const at = now();
          const url = new URL(metadata.authorization_endpoint);
          url.search = new URLSearchParams({
            client_id: clientId,
            response_type: "code",
            response_mode: "query",
            redirect_uri: continueUri,
            scope: [...new Set([...DEFAULT_SCOPES, ...scopes])]
              .join(" "),
            state,
            nonce,
            code_challenge: sha256Base64Url(verifier),
            code_challenge_method: "S256",
            prompt: "select_account",
          }).toString();
          const sessionId = sealState(
            { state, nonce, verifier, continueUri, createdAt: at },
            env,
          );
          return {
            data: { authUri: url.toString(), sessionId },
            error: null,
          };
        } catch (error) {
          return { data: null, error };
        }
      },
      async signInWithProviderRedirect({ requestUri, sessionId }) {
        try {
          const state = openState(sessionId, env);
          const callback = new URL(requestUri);
          const callbackState = callback.searchParams.get("state") || "";
          const code = callback.searchParams.get("code") || "";
          if (
            !state ||
            !state.verifier ||
            !state.nonce ||
            state.createdAt + STATE_TTL_MS < now() ||
            !timingSafeStringEqual(state.state, callbackState) ||
            !code ||
            callback.origin + callback.pathname !== state.continueUri
          ) {
            throw authError(
              "Microsoft Entra OAuth състоянието е невалидно или изтекло.",
              "ENTRA_EXTERNAL_ID_STATE_INVALID",
              400,
            );
          }
          const result = await tokenRequest({
            client_id: clientId,
            grant_type: "authorization_code",
            code,
            redirect_uri: state.continueUri,
            code_verifier: state.verifier,
            scope: DEFAULT_SCOPES.join(" "),
          });
          if (!timingSafeStringEqual(result.claims.nonce, state.nonce)) {
            throw authError(
              "Microsoft Entra nonce не съвпада.",
              "ENTRA_EXTERNAL_ID_NONCE_INVALID",
              401,
            );
          }
          return {
            data: {
              user: result.user,
              session: result.session,
              isNewUser: false,
            },
            error: null,
          };
        } catch (error) {
          return { data: null, error };
        }
      },
      async getUser(accessToken) {
        try {
          const claims = await verifyIdToken(accessToken);
          return { data: { user: normalizeUser(claims) }, error: null };
        } catch (error) {
          return { data: null, error };
        }
      },
      async refreshSession({ refresh_token: refreshToken }) {
        try {
          const currentRefreshToken = String(refreshToken || "");
          const result = await tokenRequest(
            {
              client_id: clientId,
              grant_type: "refresh_token",
              refresh_token: currentRefreshToken,
              scope: DEFAULT_SCOPES.join(" "),
            },
            currentRefreshToken,
          );
          return {
            data: { user: result.user, session: result.session },
            error: null,
          };
        } catch (error) {
          return { data: null, error };
        }
      },
      async sendVerificationEmail() {
        return {
          data: { sent: false },
          error: authError(
            "Email verification се управлява от Microsoft Entra.",
            "ENTRA_EXTERNAL_ID_EMAIL_VERIFICATION_UNSUPPORTED",
            503,
          ),
        };
      },
      async sendPasswordResetEmail() {
        return {
          data: { sent: false },
          error: authError(
            "Възстановяването на профила се управлява от Microsoft.",
            "ENTRA_EXTERNAL_ID_PASSWORD_RESET_UNSUPPORTED",
            503,
          ),
        };
      },
      async deleteAccount() {
        return unsupported(
          "Изтриването на Entra профила изисква отделно Graph разрешение и одобрение.",
          "ENTRA_EXTERNAL_ID_DELETE_UNAVAILABLE",
        );
      },
      async signOut() {},
      async probeSessionRenewal() {
        return { error: null };
      },
    }),
  });
}
