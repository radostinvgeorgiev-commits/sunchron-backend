import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import {
  isIdentityPlatformConfigured,
  resolveAuthBackend,
} from "../config/authBackend.js";
import {
  approveTesterAccess,
  assertPublicAccountAccess,
  assertTesterAccess,
  isConfiguredPrimaryUser,
  isPrimaryOwnerAccount,
  TesterAccessError,
} from "./testerAccessService.js";
import { createIdentityPlatformAuthClient } from "./identityPlatformAuthClient.js";
import { safeErrorMetadata } from "../utils/safeLogging.js";

export const USER_SESSION_COOKIE = "synchron_user_session";
const SESSION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
// The salt keeps its historical name: changing it would sign everyone out.
const SESSION_KEY_SALT = "synchron-supabase-session-v1";
let cachedEncryptionSecret = "";
let cachedEncryptionKey = null;

export class UserAuthError extends Error {
  constructor(message, status = 401, code = "AUTH_ERROR") {
    super(message);
    this.name = "UserAuthError";
    this.status = status;
    this.code = code;
  }
}

function sessionSecret(env = process.env) {
  return String(env.USER_SESSION_ENCRYPTION_KEY || "").trim();
}

export function getTesterInviteCode(env = process.env) {
  return (env.SYNCHRON_TEST_INVITE_CODE || "").trim();
}

function authConfig(env = process.env) {
  return {
    backend: resolveAuthBackend(env),
    projectConnection: isIdentityPlatformConfigured(env),
    encryptionSecret: sessionSecret(env),
  };
}

export function getUserAuthConfigurationStatus(env = process.env) {
  const config = authConfig(env);
  return {
    projectConnection: Boolean(config.backend && config.projectConnection),
    sessionProtection: config.encryptionSecret.length >= 16,
  };
}

export function getUserAuthProvider(env = process.env) {
  return resolveAuthBackend(env);
}

export function isUserAuthConfigured(env = process.env) {
  const status = getUserAuthConfigurationStatus(env);
  return status.projectConnection && status.sessionProtection;
}

export function isTesterRegistrationEnabled(env = process.env) {
  return getTesterInviteCode(env).length >= 8;
}

export function isPublicRegistration(env = process.env) {
  return (
    (env.USER_REGISTRATION_MODE ||
      (env.NODE_ENV === "production" ? "public" : "invite")) === "public"
  );
}
export function isUserRegistrationEnabled(env = process.env) {
  return (
    env.USER_REGISTRATION_MODE !== "closed" &&
    isUserAuthConfigured(env) &&
    (isPublicRegistration(env) || isTesterRegistrationEnabled(env))
  );
}

function assertTesterInviteCode(value, env = process.env) {
  const expected = getTesterInviteCode(env);
  if (expected.length < 8) {
    throw new UserAuthError(
      "Регистрацията за нови профили временно е затворена.",
      503,
      "AUTH_REGISTRATION_CLOSED",
    );
  }
  const supplied = typeof value === "string" ? value.trim() : "";
  const digest = (input) => createHash("sha256").update(input).digest();
  if (!timingSafeEqual(digest(supplied), digest(expected))) {
    throw new UserAuthError(
      "Кодът за ранен достъп е невалиден.",
      403,
      "AUTH_INVITE_INVALID",
    );
  }
}

function requireAuthConfig(env = process.env) {
  const config = authConfig(env);
  if (!config.backend || !config.projectConnection) {
    throw new UserAuthError(
      "Входът с потребителски профил още не е конфигуриран.",
      503,
      "AUTH_NOT_CONFIGURED",
    );
  }
  if (config.encryptionSecret.length < 16) {
    throw new UserAuthError(
      "Защитата на потребителските сесии още не е конфигурирана.",
      503,
      "AUTH_SESSION_KEY_MISSING",
    );
  }
  return config;
}

export function createAuthClient(env = process.env) {
  requireAuthConfig(env);
  return createIdentityPlatformAuthClient({ env });
}

function deriveSessionKey(env = process.env) {
  const { encryptionSecret } = requireAuthConfig(env);
  if (cachedEncryptionKey && cachedEncryptionSecret === encryptionSecret) {
    return cachedEncryptionKey;
  }
  cachedEncryptionSecret = encryptionSecret;
  cachedEncryptionKey = scryptSync(encryptionSecret, SESSION_KEY_SALT, 32);
  return cachedEncryptionKey;
}

export function sessionPayload(session) {
  if (
    typeof session?.access_token !== "string" ||
    typeof session?.refresh_token !== "string"
  ) {
    throw new UserAuthError(
      "Auth доставчикът не върна валидна потребителска сесия.",
      502,
      "AUTH_INVALID_SESSION",
    );
  }

  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: Number(session.expires_at) || 0,
    token_type: session.token_type || "bearer",
  };
}

export function encryptUserSession(session, env = process.env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveSessionKey(env), iv);
  const plaintext = Buffer.from(
    JSON.stringify(sessionPayload(session)),
    "utf8",
  );
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64url");
}

export function decryptUserSession(value, env = process.env) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const payload = Buffer.from(value, "base64url");
    if (payload.length < 29) return null;
    const iv = payload.subarray(0, 12);
    const tag = payload.subarray(12, 28);
    const ciphertext = payload.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", deriveSessionKey(env), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    return sessionPayload(JSON.parse(plaintext));
  } catch {
    return null;
  }
}

export function parseCookies(header = "") {
  return String(header)
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((cookies, part) => {
      const separator = part.indexOf("=");
      if (separator <= 0) return cookies;
      const key = part.slice(0, separator);
      const value = part.slice(separator + 1);
      cookies[key] = value;
      return cookies;
    }, {});
}

export function userSessionCookie(session, env = process.env) {
  return [
    `${USER_SESSION_COOKIE}=${encryptUserSession(session, env)}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`,
  ].join("; ");
}

export function clearUserSessionCookie() {
  return `${USER_SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function cleanEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) || email.length > 254) {
    throw new UserAuthError(
      "Въведи валиден имейл адрес.",
      400,
      "AUTH_INVALID_EMAIL",
    );
  }
  return email;
}

function cleanPassword(value) {
  const password = typeof value === "string" ? value : "";
  if (password.length < 8 || password.length > 128) {
    throw new UserAuthError(
      "Паролата трябва да е между 8 и 128 знака.",
      400,
      "AUTH_INVALID_PASSWORD",
    );
  }
  return password;
}

function cleanDisplayName(value, email) {
  const displayName =
    typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  if (displayName.length > 80) {
    throw new UserAuthError(
      "Името трябва да е до 80 знака.",
      400,
      "AUTH_INVALID_NAME",
    );
  }
  return displayName || email.split("@")[0];
}

function mapAuthError(error, fallbackMessage) {
  const status = Number(error?.status);
  if (status === 400 || status === 401) {
    return new UserAuthError(fallbackMessage, 401, "AUTH_INVALID_CREDENTIALS");
  }
  if (status === 422) {
    return new UserAuthError(
      error?.message || "Потребителският профил не можа да бъде създаден.",
      422,
      "AUTH_SIGNUP_REJECTED",
    );
  }
  return new UserAuthError(
    "Услугата за вход временно не е достъпна.",
    503,
    "AUTH_UNAVAILABLE",
  );
}

function mapTesterAccessError(error) {
  if (
    error instanceof TesterAccessError ||
    (typeof error?.code === "string" && error.code.startsWith("TESTER_ACCESS_"))
  ) {
    return new UserAuthError(
      error.message || "Тестовият достъп беше отказан.",
      Number(error.status) || 503,
      error.code,
    );
  }
  return new UserAuthError(
    "Проверката на тестовия достъп временно не е достъпна.",
    503,
    "TESTER_ACCESS_UNAVAILABLE",
  );
}

// Public registration admits every verified account unless its access record
// is explicitly withheld; invite mode keeps the approved-tester boundary.
function accountAccessCheck(env = process.env) {
  return isPublicRegistration(env)
    ? assertPublicAccountAccess
    : assertTesterAccess;
}

function requiresVerifiedIdentityEmail(env = process.env) {
  return (
    resolveAuthBackend(env) === "identity-platform" &&
    (isPublicRegistration(env) ||
      env.IDENTITY_PLATFORM_REQUIRE_EMAIL_VERIFICATION !== "false")
  );
}

export async function signInUser(
  { email, password },
  {
    env = process.env,
    client,
    requireTesterAccess = accountAccessCheck(env),
  } = {},
) {
  const authClient = client || createAuthClient(env);
  const credentials = {
    email: cleanEmail(email),
    password: cleanPassword(password),
  };
  const { data, error } = await authClient.auth.signInWithPassword(credentials);
  if (error || !data?.user || !data?.session) {
    throw mapAuthError(error, "Имейлът или паролата са неправилни.");
  }
  if (requiresVerifiedIdentityEmail(env) && !data.user.emailVerified) {
    if (isPublicRegistration(env) && authClient.auth.sendVerificationEmail) {
      const verification = await authClient.auth.sendVerificationEmail(
        data.session.access_token,
      );
      if (verification.data?.sent === true) {
        throw new UserAuthError(
          "Изпратихме ново писмо. Отвори линка от последното писмо и натисни „Complete verification“. Провери и папката за спам.",
          403,
          "AUTH_EMAIL_VERIFICATION_RESENT",
        );
      }
    }
    throw new UserAuthError(
      "Отвори линка от писмото и натисни „Complete verification“. После влез.",
      403,
      "AUTH_EMAIL_NOT_VERIFIED",
    );
  }
  try {
    await requireTesterAccess(data.user, { env });
  } catch (error) {
    if (
      isPublicRegistration(env) &&
      resolveAuthBackend(env) === "identity-platform" &&
      error?.code === "TESTER_ACCESS_NOT_APPROVED"
    ) {
      throw new UserAuthError(
        "Достъпът до профила още не е активен. Ако регистрацията е прекъснала, повтори я със същия имейл и парола.",
        403,
        "AUTH_REGISTRATION_INCOMPLETE",
      );
    }
    throw mapTesterAccessError(error);
  }
  return { user: data.user, session: sessionPayload(data.session) };
}

export async function registerUser(
  { email, password, displayName, inviteCode },
  { env = process.env, client, approveAccess = approveTesterAccess } = {},
) {
  const cleanCredentials = {
    email: cleanEmail(email),
    password: cleanPassword(password),
  };
  if (env.USER_REGISTRATION_MODE === "closed")
    throw new UserAuthError(
      "Регистрацията временно е затворена.",
      503,
      "AUTH_REGISTRATION_CLOSED",
    );
  const publicRegistration = isPublicRegistration(env);
  const publicIdentityRegistration =
    publicRegistration && resolveAuthBackend(env) === "identity-platform";
  if (!publicRegistration) assertTesterInviteCode(inviteCode, env);
  const authClient = client || createAuthClient(env);

  let { data, error } = await authClient.auth.signUp({
    ...cleanCredentials,
    options: {
      data: {
        display_name: cleanDisplayName(displayName, cleanCredentials.email),
      },
    },
  });
  let created = !error && Boolean(data?.user);

  const retryPublicRegistration =
    publicIdentityRegistration && error?.upstreamCode === "EMAIL_EXISTS";
  const retryInvitedRegistration =
    !publicRegistration &&
    (error ||
      !data?.user ||
      (!data?.session && data?.confirmationRequired !== true));
  if (retryPublicRegistration || retryInvitedRegistration) {
    const recovered =
      await authClient.auth.signInWithPassword(cleanCredentials);
    if (!recovered.error && recovered.data?.user && recovered.data?.session) {
      created = false;
      if (
        requiresVerifiedIdentityEmail(env) &&
        !recovered.data.user.emailVerified
      ) {
        const verification = await authClient.auth.sendVerificationEmail?.(
          recovered.data.session.access_token,
        );
        if (verification?.error) {
          throw mapAuthError(
            verification.error,
            "Имейлът за потвърждение не можа да бъде изпратен.",
          );
        }
        data = {
          user: recovered.data.user,
          session: null,
          confirmationRequired: true,
        };
      } else {
        data = recovered.data;
      }
      error = null;
    }
  }

  const isObfuscatedExistingUser =
    !data?.session &&
    Array.isArray(data?.user?.identities) &&
    data.user.identities.length === 0;
  if (isObfuscatedExistingUser) {
    throw new UserAuthError(
      "Профилът не можа да бъде създаден. Ако вече имаш профил, върни се към входа.",
      422,
      "AUTH_SIGNUP_REJECTED",
    );
  }

  if (retryPublicRegistration && error) {
    throw new UserAuthError(
      "Вече има профил с този имейл. Влез с паролата си или натисни „Забравена парола“.",
      409,
      "AUTH_EMAIL_EXISTS",
    );
  }
  if (error || !data?.user) {
    throw mapAuthError(
      error,
      "Потребителският профил не можа да бъде създаден.",
    );
  }
  try {
    await approveAccess(data.user, {
      env,
      ...(publicIdentityRegistration ? { createOnly: true } : {}),
    });
  } catch (error) {
    throw mapTesterAccessError(error);
  }
  return {
    user: data.user,
    session: data.session ? sessionPayload(data.session) : null,
    created,
    confirmationRequired: data.confirmationRequired === true || !data.session,
  };
}

function publicUser(user, env = process.env, { linkedOwner = false } = {}) {
  const provider = user.authProvider || resolveAuthBackend(env) || "identity-platform";
  const isPrimary =
    linkedOwner ||
    isConfiguredPrimaryUser({ ...user, authProvider: provider }, env);
  const email = typeof user.email === "string" ? user.email : "";
  const metadataName =
    typeof user.displayName === "string"
      ? user.displayName.trim()
      : typeof user.user_metadata?.display_name === "string"
        ? user.user_metadata.display_name.trim()
        : "";

  return {
    id: user.id,
    email,
    displayName: metadataName || email.split("@")[0] || "Потребител",
    authProvider: provider,
    role: isPrimary ? "owner" : "member",
    memoryOwnerId: isPrimary
      ? env.MEMORY_OWNER_ID || "primary-user"
      : `${provider}:${user.id}`,
  };
}

// The ID token lives an hour; then the session is renewed with the refresh
// token. Identity Platform's own words for a session that is over: the person
// signs in again. No answer, too many requests or a fault at Google is
// temporary: the session stays (RADKO 28.11: Chrome was signed out at 14:05
// UTC, exactly an hour after the Google sign-in, and nothing said why).
const SESSION_ENDED_CODES = new Set([
  "TOKEN_EXPIRED",
  "USER_DISABLED",
  "USER_NOT_FOUND",
  "INVALID_REFRESH_TOKEN",
  "INVALID_GRANT_TYPE",
  "MISSING_REFRESH_TOKEN",
  "INVALID_ID_TOKEN",
  "CREDENTIAL_TOO_OLD_LOGIN_AGAIN",
  "PROJECT_NUMBER_MISMATCH",
]);
const TEMPORARY_CODES = new Set(["TOO_MANY_ATTEMPTS_TRY_LATER", "QUOTA_EXCEEDED"]);
const SAFE_UPSTREAM_NAME = /^[A-Z][A-Z0-9_]{1,63}$/u;

function upstreamCodeOf(error) {
  const code = String(error?.upstreamCode || "").trim();
  return SAFE_UPSTREAM_NAME.test(code) ? code : "";
}

// "ended": the session is over. "temporary": try again later, the session
// stays. "refused": anything else (a key or API that may not renew, an answer
// without a session); the person signs in again, and the log says why.
export function renewalOutcome(error) {
  if (!error) return "refused";
  const code = upstreamCodeOf(error);
  if (SESSION_ENDED_CODES.has(code)) return "ended";
  const status = Number(error.status);
  if (
    TEMPORARY_CODES.has(code) ||
    !Number.isInteger(status) ||
    status === 408 ||
    status === 429 ||
    status >= 500
  ) {
    return "temporary";
  }
  return "refused";
}

// Why a renewal did not happen, by Google's names only: never a token, an
// address or Google's free text.
function logRenewal(outcome, error) {
  const details = { outcome, ...safeErrorMetadata(error) };
  const code = upstreamCodeOf(error);
  if (code) details.upstreamCode = code;
  if (SAFE_UPSTREAM_NAME.test(String(error?.upstreamReason || ""))) {
    details.reason = error.upstreamReason;
  }
  const log = outcome === "refused" ? console.error : console.warn;
  log("[User session] Renewal failed", details);
}

export async function resolveUserSession(
  cookieHeader,
  {
    env = process.env,
    client,
    requireTesterAccess = accountAccessCheck(env),
    isPrimaryOwner = isPrimaryOwnerAccount,
  } = {},
) {
  const encrypted = parseCookies(cookieHeader)[USER_SESSION_COOKIE];
  const storedSession = decryptUserSession(encrypted, env);
  if (!storedSession) return null;
  const authClient = client || createAuthClient(env);

  let currentSession = storedSession;
  let refreshed = false;
  let user = null;
  const expiresSoon =
    !storedSession.expires_at ||
    storedSession.expires_at * 1000 <= Date.now() + 60_000;

  if (!expiresSoon) {
    const result = await authClient.auth.getUser(storedSession.access_token);
    if (!result.error && result.data?.user) user = result.data.user;
  }

  if (!user) {
    const result = await authClient.auth.refreshSession({
      refresh_token: storedSession.refresh_token,
    });
    if (result.error || !result.data?.session || !result.data?.user) {
      const outcome = renewalOutcome(result.error);
      logRenewal(outcome, result.error);
      // A passing fault keeps the session: the request answers 503 and the
      // next one renews it.
      if (outcome === "temporary") {
        throw new UserAuthError(
          "Входът временно не е достъпен. Опитай отново след малко.",
          503,
          "AUTH_UNAVAILABLE",
        );
      }
      return null;
    }
    currentSession = sessionPayload(result.data.session);
    user = result.data.user;
    refreshed = true;
  }

  const identity = await resolveVerifiedUser(user, { env, requireTesterAccess, isPrimaryOwner });
  return identity ? { user: identity, session: currentSession, refreshed } : null;
}

async function resolveVerifiedUser(user, {
  env,
  requireTesterAccess = accountAccessCheck(env),
  isPrimaryOwner = isPrimaryOwnerAccount,
}) {
  if (requiresVerifiedIdentityEmail(env) && !user.emailVerified) return null;
  try {
    await requireTesterAccess(user, { env });
  } catch (error) {
    if (
      error?.code === "TESTER_ACCESS_NOT_APPROVED" ||
      error?.code === "ACCOUNT_ACCESS_REVOKED"
    )
      return null;
    // The account check could not read its record just now (Firestore
    // answered 5xx or not at all). That is the same passing fault as a
    // renewal without an answer: the sign-in is kept, a page opened in the
    // browser says to try again, and the site's page reads the sign-in once
    // more. Nothing is let in: the request still fails.
    if (error?.code === "TESTER_ACCESS_UNAVAILABLE" && Number(error?.status) === 503) {
      console.warn("[User session] Account check unavailable", { code: error.code });
      throw new UserAuthError(
        "Входът временно не е достъпен. Опитай отново след малко.",
        503,
        "AUTH_UNAVAILABLE",
      );
    }
    throw error;
  }

  const provider = user.authProvider || resolveAuthBackend(env) || "identity-platform";
  const linkedOwner = await isPrimaryOwner(
    { ...user, authProvider: provider },
    { env },
  );
  return publicUser(user, env, { linkedOwner });
}

// Narrow native API callers can present an Identity Platform ID token.
// Identity Platform validates it for this project; never trust decoded claims.
export async function resolveMobileUser(accessToken, { env = process.env, client, ...checks } = {}) {
  if (resolveAuthBackend(env) !== "identity-platform" || typeof accessToken !== "string" ||
      accessToken.length > 4096 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(accessToken)) return null;
  const { data, error } = await (client || createAuthClient(env)).auth.getUser(accessToken);
  if (error || !data?.user) {
    if (error && renewalOutcome(error) === "temporary") {
      throw new UserAuthError("Входът временно не е достъпен. Опитай отново.", 503, "AUTH_UNAVAILABLE");
    }
    return null;
  }
  return resolveVerifiedUser(data.user, { env, ...checks });
}

export async function signOutUser(
  cookieHeader,
  { env = process.env, client } = {},
) {
  const encrypted = parseCookies(cookieHeader)[USER_SESSION_COOKIE];
  const storedSession = decryptUserSession(encrypted, env);
  if (!storedSession) return;
  const authClient = client || createAuthClient(env);
  try {
    await authClient.auth.signOut(storedSession.access_token);
  } catch {
    // The local cookie is cleared even when the upstream session has expired.
  }
}

// Sends a password reset email. The response never reveals whether an
// account exists for the address.
export async function requestPasswordReset(
  { email },
  { env = process.env, client } = {},
) {
  const cleanAddress = cleanEmail(email);
  const authClient = client || createAuthClient(env);
  if (typeof authClient?.auth?.sendPasswordResetEmail !== "function") {
    throw new UserAuthError(
      "Смяната на парола временно не е достъпна.",
      503,
      "AUTH_PASSWORD_RESET_UNAVAILABLE",
    );
  }
  const { error } = await authClient.auth.sendPasswordResetEmail(cleanAddress);
  const upstream = [error?.upstreamCode, error?.code, error?.message]
    .filter(Boolean)
    .join(" ");
  if (error && !/EMAIL_NOT_FOUND|USER_NOT_FOUND/u.test(upstream)) {
    if (Number(error?.status) === 429 || /TOO_MANY/u.test(upstream)) {
      throw new UserAuthError(
        "Твърде много опити. Опитай отново след малко.",
        429,
        "AUTH_RATE_LIMITED",
      );
    }
    throw new UserAuthError(
      "Писмото за нова парола не можа да бъде изпратено. Опитай отново.",
      503,
      "AUTH_PASSWORD_RESET_FAILED",
    );
  }
  return { sent: true };
}
