import { randomBytes, timingSafeEqual } from "node:crypto";

import { markStartHost } from "../middleware/returnToConnectStart.js";
import { approveTesterAccess } from "./testerAccessService.js";
import {
  GOOGLE_EXTRA_SCOPES,
  GOOGLE_MEMBER_SCOPES,
} from "./googleDriveService.js";
import {
  createAuthClient,
  isPublicRegistration,
  sessionPayload,
  UserAuthError,
} from "./userAuthService.js";
import { publicOrigin } from "../config/publicOrigin.js";

// "Вход с Google": the browser goes to Google, comes back with a one-time
// code, the server swaps it for a Google ID token and hands that to Identity
// Platform (accounts:signInWithIdp), which signs the person in or creates the
// account. No password and no confirmation email are involved.

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_SIGN_IN_STATE_COOKIE = "synchron_google_signin_state";
const STATE_MAX_AGE_SECONDS = 600;
const CALLBACK_PATH = "/api/auth/google/callback";

// Switched on in code once the Google provider is enabled in Identity
// Platform; GOOGLE_SIGN_IN=on|off in the environment overrides it.
const GOOGLE_SIGN_IN_ENABLED_IN_CODE = true;

function clientId(env) {
  return String(env.GOOGLE_SIGN_IN_CLIENT_ID || env.GOOGLE_CLIENT_ID || "").trim();
}
function clientSecret(env) {
  return String(env.GOOGLE_SIGN_IN_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET || "").trim();
}

export function isGoogleSignInEnabled(env = process.env) {
  const flag = String(env.GOOGLE_SIGN_IN || "").trim().toLowerCase();
  const enabled = flag ? flag === "on" : GOOGLE_SIGN_IN_ENABLED_IN_CODE;
  return Boolean(enabled && clientId(env) && clientSecret(env) && isPublicRegistration(env));
}

// The Drive/Gmail connection already has a redirect address registered with
// the same Google OAuth client. Sign-in reuses it, so nothing new has to be
// added in the Google console; server.js hands sign-in callbacks to this
// service before the Drive router sees them.
export const SHARED_GOOGLE_CALLBACK_PATH = "/api/google/callback";

export function googleSignInRedirectUri(env = process.env) {
  const shared = String(env.GOOGLE_REDIRECT_URI || "").trim();
  try {
    if (shared && new URL(shared).pathname === SHARED_GOOGLE_CALLBACK_PATH) return shared;
  } catch {
    // not a URL; use the dedicated callback
  }
  const origin = publicOrigin(env);
  return `${origin}${CALLBACK_PATH}`;
}

// True when this callback belongs to a sign-in started here (its state
// matches the sign-in cookie), not to a Drive/Gmail connection.
export function isGoogleSignInCallback({ state, cookieHeader } = {}) {
  return sameState(readStateCookie(cookieHeader), state);
}

function stateCookie(value, maxAge) {
  return [
    `${GOOGLE_SIGN_IN_STATE_COOKIE}=${value}`,
    "Path=/api",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ].join("; ");
}

export function clearGoogleSignInStateCookie() {
  return stateCookie("", 0);
}

// A sign-in whose start was moved here from the site's other name
// (src/middleware/startOnCallbackOrigin.js) carries this mark in its state.
// The state comes back from Google and must match the cookie, so the mark is
// the one set at the start; forging it can only switch the owner link off.
const MOVED_STATE_PREFIX = "moved.";

export function isMovedSignInState(state) {
  return String(state || "").startsWith(MOVED_STATE_PREFIX);
}

// startHost: the work center's name when the sign-in finishes there
// (src/middleware/startOnCallbackOrigin.js); the state then carries its mark.
export function startGoogleSignIn({ env = process.env, moved = false, startHost = "" } = {}) {
  if (!isGoogleSignInEnabled(env)) {
    throw new UserAuthError("Входът с Google още не е включен.", 503, "AUTH_GOOGLE_DISABLED");
  }
  const nonce = `${moved ? MOVED_STATE_PREFIX : ""}${randomBytes(24).toString("base64url")}`;
  const state = startHost ? markStartHost(nonce, startHost) : nonce;
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  // Request ONLY the exact non-restricted scopes configured in Google Cloud
  // Console Data Access (gmail.send, calendar.events, contacts, youtube.readonly;
  // drive.file stays on ?add=save) for 100% OAuth Scope Matching (no Restricted scopes).
  const scopes = [
    ...new Set([
      "openid",
      "email",
      "profile",
      ...GOOGLE_MEMBER_SCOPES,
      GOOGLE_EXTRA_SCOPES.youtube,
    ]),
  ];
  url.search = new URLSearchParams({
    client_id: clientId(env),
    redirect_uri: googleSignInRedirectUri(env),
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",
    state,
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), cookie: stateCookie(state, STATE_MAX_AGE_SECONDS) };
}

function readStateCookie(cookieHeader = "") {
  for (const part of String(cookieHeader).split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === GOOGLE_SIGN_IN_STATE_COOKIE) return rest.join("=");
  }
  return "";
}

function sameState(expected, actual) {
  const a = Buffer.from(String(expected || ""));
  const b = Buffer.from(String(actual || ""));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export async function finishGoogleSignIn(
  { code, state, error, cookieHeader },
  {
    env = process.env,
    fetchImpl = globalThis.fetch,
    client,
    approveAccess = approveTesterAccess,
  } = {},
) {
  if (!isGoogleSignInEnabled(env)) {
    throw new UserAuthError("Входът с Google още не е включен.", 503, "AUTH_GOOGLE_DISABLED");
  }
  if (error) {
    throw new UserAuthError("Входът с Google беше отказан.", 401, "AUTH_GOOGLE_CANCELLED");
  }
  if (!sameState(readStateCookie(cookieHeader), state) || typeof code !== "string" || !code) {
    throw new UserAuthError(
      "Входът с Google изтече или е отворен в друг прозорец. Опитай пак.",
      400,
      "AUTH_GOOGLE_STATE_INVALID",
    );
  }

  const redirectUri = googleSignInRedirectUri(env);
  let tokens;
  try {
    const response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId(env),
        client_secret: clientSecret(env),
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    tokens = await response.json().catch(() => ({}));
    if (!response.ok || typeof tokens.id_token !== "string") throw new Error("token");
  } catch {
    throw new UserAuthError("Google не потвърди входа. Опитай пак.", 502, "AUTH_GOOGLE_TOKEN_FAILED");
  }

  const authClient = client || createAuthClient(env);
  const { data, error: idpError } = await authClient.auth.signInWithGoogleIdToken({
    idToken: tokens.id_token,
    requestUri: redirectUri,
  });
  if (idpError || !data?.user || !data?.session) {
    const upstream = String(idpError?.upstreamCode || "");
    if (upstream === "NEED_CONFIRMATION") {
      throw new UserAuthError(
        "Този имейл вече има профил с парола. Влез с паролата си от „Имаш профил с имейл и парола?“.",
        409,
        "AUTH_GOOGLE_PASSWORD_ACCOUNT",
      );
    }
    if (/OPERATION_NOT_ALLOWED|INVALID_IDP_RESPONSE/u.test(upstream)) {
      throw new UserAuthError(
        "Входът с Google още не е включен в Identity Platform.",
        503,
        "AUTH_GOOGLE_PROVIDER_DISABLED",
      );
    }
    throw new UserAuthError("Входът с Google временно не е достъпен.", 503, "AUTH_GOOGLE_FAILED");
  }

  try {
    // createOnly accepts an already approved record and refuses a revoked one.
    await approveAccess(data.user, { env, createOnly: true });
  } catch (cause) {
    throw new UserAuthError(
      cause?.message || "Достъпът до профила не можа да бъде потвърден.",
      Number(cause?.status) || 503,
      cause?.code || "AUTH_GOOGLE_ACCESS_FAILED",
    );
  }
  return {
    user: data.user,
    session: sessionPayload(data.session),
    created: data.isNewUser === true,
    googleTokens:
      typeof tokens.access_token === "string" && tokens.access_token
        ? {
            access_token: tokens.access_token,
            ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
            ...(tokens.expires_in ? { expires_in: tokens.expires_in } : {}),
            ...(tokens.scope ? { scope: tokens.scope } : {}),
            ...(tokens.id_token ? { id_token: tokens.id_token } : {}),
          }
        : null,
  };
}
