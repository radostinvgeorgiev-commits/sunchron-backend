import express from "express";
import {
  requestPasswordReset,
  resolveVerifiedUserIdentity,
  clearUserSessionCookie,
  getUserAuthConfigurationStatus,
  getUserAuthProvider,
  isPublicRegistration,
  isUserAuthConfigured,
  signInUser,
  signOutUser,
  userSessionCookie,
  UserAuthError,
} from "../services/userAuthService.js";
import {
  disconnectGitHubSession,
  getGitHubSession,
  isAuthorizedGitHubLogin,
  parseGitHubCookies,
} from "../services/githubOAuthService.js";
import { linkPrimaryOwnerAccount } from "../services/testerAccessService.js";
import { resolveRequestIdentity } from "../middleware/ownerAuth.js";
import { directMessageHandleForOwner } from "../services/directMessageService.js";
import {
  clearGoogleSignInStateCookie,
  finishGoogleSignIn,
  isGoogleSignInEnabled,
  isMovedSignInState,
  startGoogleSignIn,
} from "../services/googleSignInService.js";
import {
  restoreGoogleSignInConnection,
  googleSessionCookie,
  GOOGLE_MEMBER_SCOPES,
  GOOGLE_EXTRA_SCOPES,
  GOOGLE_PENDING_SESSION_ID,
} from "../services/googleDriveService.js";
import {
  isGitHubSignInEnabled,
  startGitHubSignIn,
} from "../services/githubSignInService.js";
import {
  clearProviderSignInCookie,
  finishProviderSignIn,
  providerSignInStatus,
  SIGN_IN_PROVIDERS,
  startProviderSignIn,
} from "../services/providerSignInService.js";
import { logSafeError } from "../utils/safeLogging.js";
import { afterSignInPath, clearAfterSignInCookie } from "../middleware/signInFirst.js";
import { signInFinishesWhereStarted } from "../middleware/startOnCallbackOrigin.js";
import { recordActivity } from "../services/activityService.js";
import { voiceRequestBinding } from "../utils/voiceBinding.js";
import { revokePushOnLogout, PUSH_DEVICE_COOKIE } from "../services/pushNotificationService.js";

const router = express.Router();

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  next();
});

function sendAuthError(res, error) {
  const known = error instanceof UserAuthError;
  return res.status(known ? error.status : 500).json({
    error: known
      ? error.message
      : "Входът временно не е достъпен. Опитай отново.",
    code: known ? error.code : "AUTH_UNEXPECTED_ERROR",
  });
}

router.get("/session", async (req, res) => {
  try {
    const identity = await resolveRequestIdentity(req, res);
    return res.json({
      configured: isUserAuthConfigured(),
      configuration: getUserAuthConfigurationStatus(),
      // New profiles are made only by signing in with an outside account
      // (Google today). Existing email/password profiles can still sign in.
      registrationEnabled:
        isUserAuthConfigured() &&
        (isGoogleSignInEnabled() ||
          isGitHubSignInEnabled() ||
          Object.values(providerSignInStatus()).some(Boolean)),
      registrationMode: isPublicRegistration() ? "public" : "invite",
      passwordRegistration: false,
      googleSignIn: isGoogleSignInEnabled(),
      githubSignIn: isGitHubSignInEnabled(),
      providerSignIn: providerSignInStatus(),
      authProvider: getUserAuthProvider(),
      authenticated: Boolean(identity),
      user: identity
        ? {
            id: identity.id,
            email: identity.email || null,
            displayName: identity.displayName,
            role: identity.role,
            authProvider: identity.authProvider,
            // Opaque current DM handle from the same verified owner mapping.
            // Used only to fence the shell against a later cookie/account change.
            dmHandle: directMessageHandleForOwner(identity),
            voiceBinding: voiceRequestBinding(identity),
          }
        : null,
    });
  } catch (error) {
    return sendAuthError(res, error);
  }
});

router.post("/login", async (req, res) => {
  try {
    const result = await signInUser(req.body || {});
    res.setHeader("Set-Cookie", userSessionCookie(result.session));
    return res.json({
      authenticated: true,
      user: {
        id: result.user.id,
        email: result.user.email,
      },
    });
  } catch (error) {
    return sendAuthError(res, error);
  }
});

// Registration with an email and a password is closed: a new profile is made
// by the first sign-in with Google (or another outside account). Profiles that
// already have a password keep working through /login and /password-reset.
router.post("/register", (_req, res) => {
  return res.status(410).json({
    error:
      "Нов профил с имейл и парола вече не се прави. Натисни „Продължи с Google“ — профилът се създава сам при първия вход.",
    code: "AUTH_PASSWORD_SIGNUP_REMOVED",
  });
});

router.get("/google/start", (req, res) => {
  try {
    // moved=1: the start came from the site's other name, where nobody was
    // signed in (src/middleware/startOnCallbackOrigin.js).
    // On the work center the sign-in finishes where it was pressed: its state
    // carries that name (src/middleware/startOnCallbackOrigin.js).
    const host = req.get("host");
    const { url, cookie } = startGoogleSignIn({
      moved: req.query.moved === "1",
      startHost: signInFinishesWhereStarted("/api/auth/google/start", host) ? host : "",
    });
    res.setHeader("Set-Cookie", cookie);
    return res.redirect(302, url);
  } catch (error) {
    logSafeError("[Google sign-in] start", error);
    return res.redirect(302, `/?auth_error=${encodeURIComponent(error.code || "AUTH_GOOGLE_FAILED")}`);
  }
});

// "Вход с GitHub" for every person. The callback is the GitHub app's
// registered /api/github/callback (githubOAuthRouter), told apart from the
// owner's connection by its own state cookie.
router.get("/github/start", (req, res) => {
  try {
    const host = req.get("host");
    const { url, cookie } = startGitHubSignIn({
      startHost: signInFinishesWhereStarted("/api/auth/github/start", host) ? host : "",
    });
    res.setHeader("Set-Cookie", cookie);
    return res.redirect(302, url);
  } catch (error) {
    logSafeError("[GitHub sign-in] start", error);
    return res.redirect(302, `/?auth_error=${encodeURIComponent(error.code || "AUTH_GITHUB_FAILED")}`);
  }
});

// "Вход с Facebook" / "Вход с Microsoft" through Identity Platform's own
// redirect flow (providerSignInService).
export function createProviderSignInHandlers(
  name,
  {
    start = startProviderSignIn,
    finish = finishProviderSignIn,
    logError = logSafeError,
  } = {},
) {
  const failed = (res, error) =>
    res.redirect(
      302,
      `/?auth_error=${encodeURIComponent(error?.code || `AUTH_${name.toUpperCase()}_FAILED`)}`,
    );
  return {
    async start(_req, res) {
      try {
        const { url, cookie } = await start(name);
        res.setHeader("Set-Cookie", cookie);
        return res.redirect(302, url);
      } catch (error) {
        logError(`[${name} sign-in] start`, error);
        return failed(res, error);
      }
    },
    async callback(req, res) {
      try {
        const result = await finish(name, {
          query: req.query,
          cookieHeader: req.headers.cookie,
          originalUrl: req.originalUrl,
        });
        if (result.created) recordActivity({ registrations: 1 });
        res.setHeader("Set-Cookie", [
          userSessionCookie(result.session),
          clearProviderSignInCookie(name),
        ]);
        return res.redirect(302, "/");
      } catch (error) {
        logError(`[${name} sign-in] callback`, error);
        res.setHeader("Set-Cookie", clearProviderSignInCookie(name));
        return failed(res, error);
      }
    },
  };
}

for (const name of Object.keys(SIGN_IN_PROVIDERS)) {
  const handlers = createProviderSignInHandlers(name);
  router.get(`/${name}/start`, handlers.start);
  router.get(`/${name}/callback`, handlers.callback);
}

// "Вход с Google" finished in a browser that already holds the verified owner
// GitHub session links that Google account to the owner: from then on a
// Google sign-in alone opens the owner's memory and tools. The sign-in itself
// is protected by the one-time state cookie, so nobody can push their own
// Google account into the owner's browser. A sign-in moved here from the
// site's other name never links: it was started on a page where nobody was
// signed in, so the owner session on this name says nothing about who picked
// the Google account.
async function ownerGitHubSessionPresent(cookieHeader, getSession) {
  const cookies = parseGitHubCookies(cookieHeader);
  if (!cookies.synchron_github_session) return false;
  const session = await getSession(cookies.synchron_github_session);
  return Boolean(session && isAuthorizedGitHubLogin(session.login));
}

export function createGoogleSignInCallbackHandler({
  finish = finishGoogleSignIn,
  getSession = getGitHubSession,
  linkOwner = linkPrimaryOwnerAccount,
  saveGoogleSession = restoreGoogleSignInConnection,
  resolveGoogleOwner = resolveVerifiedUserIdentity,
  logError = logSafeError,
} = {}) {
  return async function googleSignInCallback(req, res) {
    try {
      const result = await finish({
        code: req.query.code,
        state: req.query.state,
        error: req.query.error,
        cookieHeader: req.headers.cookie,
      });
      if (result.created) recordActivity({ registrations: 1 });
      let ownerLinked = false;
      try {
        if (
          !isMovedSignInState(req.query.state) &&
          (await ownerGitHubSessionPresent(req.headers.cookie, getSession))
        ) {
          await linkOwner(result.user);
          ownerLinked = true;
        }
      } catch (linkError) {
        logError("[Google sign-in] owner link", linkError);
      }
      // Auto-connect Google Workspace (Gmail send, Calendar, Contacts) on
      // sign-in itself so the user does not have to click "Connect" again.
      const googleCookies = [];
      let googleProblem = "";
      if (result.googleTokens?.access_token && typeof saveGoogleSession === "function") {
        try {
          const googleOwner = await resolveGoogleOwner(result.user);
          if (!googleOwner?.memoryOwnerId || (ownerLinked && googleOwner.role !== "owner"))
            throw new Error("Google owner identity unavailable");
          const googleSessionId = await saveGoogleSession(
            result.googleTokens,
            googleOwner,
          );
          if (googleSessionId) {
            googleCookies.push(googleSessionCookie(googleSessionId));
          }
        } catch (googleSessionError) {
          googleProblem = googleSessionError?.code === "GOOGLE_ACCOUNT_MISMATCH" ? "account" : "pending";
          // Do not restore an unrelated/ambiguous old Google grant in this
          // browser after the authenticated identity changed. The user can
          // explicitly reconnect; no token or scope is granted by this marker.
          googleCookies.push(googleSessionCookie(GOOGLE_PENDING_SESSION_ID));
          logError("[Google sign-in] auto-connect session", googleSessionError);
        }
      }
      // A connect link opened before the sign-in continues by itself
      // (src/middleware/signInFirst.js).
      const next = afterSignInPath(req.headers.cookie);
      const clearNext = next ? [clearAfterSignInCookie()] : [];
      // A protected Connect link may have sent a signed-out user to sign-in.
      // Sign-in already obtained these approved scopes; don't immediately
      // launch a second OAuth consent flow for the same grant.
      const granted = new Set(String(result.googleTokens?.scope || "").split(/\s+/u));
      const baseGranted = GOOGLE_MEMBER_SCOPES.filter((scope) => scope.startsWith("https://"))
        .every((scope) => granted.has(scope));
      const alreadyConnected = !googleProblem && googleCookies.length > 0 && baseGranted &&
        (next === "/api/google/connect" ||
          (next === "/api/google/connect?add=youtube" && granted.has(GOOGLE_EXTRA_SCOPES.youtube)));
      const destination = googleProblem
        ? (googleProblem === "account" ? "/?google=error&reason=account" : "/?google=pending")
        : alreadyConnected ? "/?google=connected" : next;
      if (ownerLinked) {
        // Keep the owner GitHub session; the new Google session is not needed
        // in this browser, and the owner should land as the owner.
        res.setHeader("Set-Cookie", [
          clearGoogleSignInStateCookie(),
          ...googleCookies,
          ...clearNext,
        ]);
        return res.redirect(302, destination || "/?owner_google_linked=1");
      }
      res.setHeader("Set-Cookie", [
        userSessionCookie(result.session),
        clearGoogleSignInStateCookie(),
        ...googleCookies,
        ...clearNext,
      ]);
      return res.redirect(302, destination || "/");
    } catch (error) {
      logError("[Google sign-in] callback", error);
      res.setHeader("Set-Cookie", clearGoogleSignInStateCookie());
      return res.redirect(
        302,
        `/?auth_error=${encodeURIComponent(error.code || "AUTH_GOOGLE_FAILED")}`,
      );
    }
  };
}

export const handleGoogleSignInCallback = createGoogleSignInCallbackHandler();
router.get("/google/callback", handleGoogleSignInCallback);

router.post("/password-reset", async (req, res) => {
  try {
    await requestPasswordReset({ email: req.body?.email });
    return res.status(202).json({ sent: true });
  } catch (error) {
    return sendAuthError(res, error);
  }
});

router.post("/logout", async (req, res) => {
  // A registered browser keeps its opaque device id in an HttpOnly cookie.
  // Never clear a different account's devices or assert revocation on failure.
  const pushRevoked=await revokePushOnLogout(req,res,{resolveIdentity:resolveRequestIdentity});
  try {
    await signOutUser(req.headers.cookie);
    const githubCookies = parseGitHubCookies(req.headers.cookie);
    await disconnectGitHubSession(githubCookies.synchron_github_session);
  } catch (error) {
    logSafeError("[User logout]", error);
  }
  res.setHeader("Set-Cookie", [
    clearUserSessionCookie(),
    "synchron_github_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
  ]);
  if(pushRevoked===true)res.clearCookie(PUSH_DEVICE_COOKIE,{httpOnly:true,secure:true,sameSite:"strict",path:"/"});
  return res.json({ authenticated: false, ...(pushRevoked!==null ? {pushRevoked} : {}) });
});

export default router;
