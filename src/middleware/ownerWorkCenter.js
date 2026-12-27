import { posix as pathUtil } from "node:path";
import { resolveRequestIdentity, requirePrimaryOwner } from "./ownerAuth.js";
import { OLD_SITE_HOSTS } from "./redirectOldSiteName.js";
import { logSafeError } from "../utils/safeLogging.js";

export function requestHost(req) {
  return String(req.get?.("host") || "").trim().toLowerCase().replace(/:\d+$/u, "").replace(/\.$/u, "");
}
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
export function isWorkCenterRequest(req, env = process.env) {
  const host = requestHost(req);
  return OLD_SITE_HOSTS.has(host) ||
    (["test", "development"].includes(env.NODE_ENV) && LOOPBACK_HOSTS.has(host));
}
export function ownerWorkAllowed(req) {
  return req.owner?.role === "owner" && isWorkCenterRequest(req);
}
// Only the tool authorization view is reduced; user ID, memory namespace,
// login, Google context and the actual account/billing role stay unchanged.
export function ownerToolIdentity(req) {
  return req.owner?.role === "owner" && !isWorkCenterRequest(req)
    ? { ...req.owner, role: "member" }
    : req.owner;
}
export function requireWorkCenterOwner(req, res, next) {
  return requirePrimaryOwner(req, res, () => {
    if (!isWorkCenterRequest(req)) {
      res.set("Cache-Control", "no-store");
      return res.status(403).json({
        code: "OWNER_WORK_CENTER_REQUIRED",
        error: "Инструментът е достъпен в отделния режим за собственика.",
      });
    }
    return next();
  });
}

const PAGE = /^\/(?:owner|panel|work)(?:\.html?)?\/?$/iu;
const ROOT = /^\/(?:index\.html?)?$/iu;
const DENIED = '<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ограничен достъп</title><main><h1>Само за собственика</h1><p>Това е отделният работен център. Личният аватар е на потребителския сайт.</p><p><a href="https://novariumai.com/">Към NovariumAI</a></p><p><a href="/">Вход</a></p></main></html>';

// Match once for both the bounded rate limiter and the page gate. Encoded
// aliases and old-host root session checks consume the same page-only budget;
// every unrelated API, consumer page and callback is excluded.
function ownerPageMatch(req) {
  if (!["GET", "HEAD"].includes(req.method)) return null;
  let path;
  try { path = pathUtil.normalize(decodeURIComponent(req.path)); } catch { return null; }
  const ownerPage = PAGE.test(path);
  const ownerRoot = ROOT.test(path) && OLD_SITE_HOSTS.has(requestHost(req));
  return ownerPage || ownerRoot ? { path, ownerPage, ownerRoot } : null;
}
export function isOwnerPageRequest(req) {
  return ownerPageMatch(req) !== null;
}

// Before express.static, so neither the .html URL nor an async fetch can
// bypass the role check. The legacy document redirect runs first.
export function ownerPageGate({ identify = resolveRequestIdentity } = {}) {
  return async (req, res, next) => {
    const matched = ownerPageMatch(req);
    if (!matched) return next();
    const { path, ownerPage, ownerRoot } = matched;
    res.set("Cache-Control", "no-store, max-age=0");
    if (ownerPage && !isWorkCenterRequest(req)) return res.status(404).send("Страницата не е достъпна.");
    try {
      const identity = await identify(req, res);
      if (!identity && ownerRoot) return next(); // Existing owner sign-in and Google review pages.
      if (!identity) return res.redirect(302, "/?owner_login=1");
      if (identity.role !== "owner") return res.status(403).type("html").send(DENIED);
      if (ownerRoot) return next();
      const page = /^\/panel(?:\.html?)?\/?$/iu.test(path) ? "panel.html" : "owner.html";
      return res.sendFile(page, { root: "public" });
    } catch (error) {
      logSafeError("[Owner work center] Session", error);
      return res.status(503).type("html").send("<h1>Входът временно не е достъпен. Опитай отново.</h1>");
    }
  };
}
