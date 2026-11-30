import {
  getGitHubSession,
  isAuthorizedGitHubLogin,
  parseGitHubCookies,
} from "../services/githubOAuthService.js";
import {
  clearUserSessionCookie,
  resolveUserSession,
  resolveMobileUser,
  userSessionCookie,
} from "../services/userAuthService.js";
import { logSafeError } from "../utils/safeLogging.js";
import { isPassingSignInFault, opensAsPage, sendSignInBusy } from "./signInBusy.js";

export function resolveMemoryOwnerId(login, env = process.env) {
  const normalizedLogin =
    typeof login === "string" ? login.trim().toLocaleLowerCase("en-US") : "";
  if (!normalizedLogin) return "";

  // Preserve the existing single-owner production data while binding access
  // to the verified GitHub identity. Future authorized users receive their own
  // stable namespace instead of sharing the legacy owner id.
  if (isAuthorizedGitHubLogin(normalizedLogin, env)) {
    const legacyOwnerId =
      typeof env.MEMORY_OWNER_ID === "string" ? env.MEMORY_OWNER_ID.trim() : "";
    return legacyOwnerId || "primary-user";
  }

  return `github:${normalizedLogin}`;
}

export async function resolveRequestIdentity(
  req,
  res,
  { getUserSession = resolveUserSession, getSession = getGitHubSession } = {},
) {
  const cookies = parseGitHubCookies(req.headers.cookie);
  if (cookies.synchron_github_session) {
    const githubSession = await getSession(cookies.synchron_github_session);
    if (githubSession && isAuthorizedGitHubLogin(githubSession.login)) {
      // Keep the owner's own user session cookie (e.g. Google sign-in) so
      // disconnecting GitHub never logs the owner out or drops Google.
      // Only clear a stale or non-owner tester cookie.
      if (cookies.synchron_user_session) {
        const userSession = await getUserSession(req.headers.cookie).catch(() => null);
        if (userSession?.user?.role !== "owner") {
          res.append("Set-Cookie", clearUserSessionCookie());
        }
      }
      return {
        id: githubSession.login.toLocaleLowerCase("en-US"),
        login: githubSession.login,
        displayName: "Радко",
        role: "owner",
        authProvider: "github",
        memoryOwnerId: resolveMemoryOwnerId(githubSession.login),
      };
    }
  }

  const userSession = await getUserSession(req.headers.cookie);
  if (userSession?.user) {
    if (userSession.refreshed && userSession.session) {
      res.append("Set-Cookie", userSessionCookie(userSession.session));
    }
    return {
      id: userSession.user.id,
      email: userSession.user.email,
      displayName: userSession.user.displayName,
      role: userSession.user.role,
      authProvider: userSession.user.authProvider || "identity-platform",
      memoryOwnerId: userSession.user.memoryOwnerId,
    };
  }

  if (cookies.synchron_user_session) {
    res.append("Set-Cookie", clearUserSessionCookie());
  }

  return null;
}

// Allow only the native read milestone, not admin or chat tool execution.
export function createNativeReadSession({
  web, allowPath, enabled, getUser = resolveMobileUser,
  limiter = (_req, _res, proceed) => proceed(),
} = {}) {
  return async function nativeReadSession(req, res, next) {
    const authorization = req.headers.authorization;
    if (!enabled() || req.method !== "GET" || !allowPath(req.path) || authorization === undefined) {
      return web(req, res, next);
    }
    res.setHeader("Cache-Control", "no-store");
    return limiter(req, res, async () => {
      try {
        const token = typeof authorization === "string" && /^Bearer ([^\s,]+)$/iu.exec(authorization)?.[1];
        const identity = token && await getUser(token);
        if (!identity) return res.status(401).json({ code: "AUTH_REQUIRED" });
        req.owner = identity;
        return next();
      } catch (error) {
        logSafeError("[Native read auth]", error);
        return res.status(503).json({ code: "AUTH_UNAVAILABLE" });
      }
    });
  };
}

export function createRequireOwnerSession({
  getSession = getGitHubSession,
  getUserSession = resolveUserSession,
} = {}) {
  return async function requireOwnerSession(req, res, next) {
    try {
      const identity = await resolveRequestIdentity(req, res, {
        getSession,
        getUserSession,
      });
      if (!identity) {
        return res.status(401).json({
          error:
            "Трябва да влезеш в потребителския си профил, за да използваш NovariumAI.",
          code: "AUTH_REQUIRED",
        });
      }

      req.owner = identity;
      return next();
    } catch (error) {
      logSafeError("[Owner auth]", error);
      // A page the browser opened itself (the return from Google after a
      // connect) gets a page to reload, not bare JSON; the site's own requests
      // keep the JSON answer.
      if (isPassingSignInFault(error) && opensAsPage(req)) return sendSignInBusy(res);
      return res.status(503).json({
        error: "Проверката на собственика временно не е достъпна.",
        code: "OWNER_AUTH_UNAVAILABLE",
      });
    }
  };
}

export function requirePrimaryOwner(req, res, next) {
  if (req.owner?.role !== "owner") {
    return res.status(403).json({
      error: "Този инструмент е достъпен само за собственика.",
      code: "OWNER_ONLY",
    });
  }
  return next();
}

export const requireOwnerSession = createRequireOwnerSession();
