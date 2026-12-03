import express from "express";
import {
  buildM365AuthUrl,
  createM365Nonce,
  createM365Session,
  disconnectM365Session,
  exchangeM365Code,
  getM365Config,
  getM365Session,
  hasM365Session,
  isM365Configured,
  listM365CalendarEvents,
  listM365DriveFiles,
  listM365Messages,
  M365ConnectorError,
  parseM365Cookies,
  sessionBelongsToOwner,
} from "../services/microsoft365ConnectorService.js";
import { logSafeError } from "../utils/safeLogging.js";
import { markStartHost } from "../middleware/returnToConnectStart.js";

const COOKIE_OPTIONS =
  "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000";
const STATE_COOKIE = "synchron_m365_state";
const SESSION_COOKIE = "synchron_m365_session";

function ownerId(req) {
  return typeof req.owner?.id === "string" ? req.owner.id.trim() : "";
}

function parseLimit(value, fallback = 10) {
  const parsed = Number.parseInt(String(value || ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, 1), 50);
}

function sendError(res, error) {
  const known = error instanceof M365ConnectorError;
  return res.status(known ? error.status : 500).json({
    error: known ? error.message : "Microsoft 365 временно не е достъпен.",
    code: known ? error.code : "M365_UNEXPECTED_ERROR",
  });
}

function sessionCookieId(req, parseCookies = parseM365Cookies) {
  return parseCookies(req.headers.cookie || "")[SESSION_COOKIE] || "";
}

export function createMicrosoft365Router({
  getConfig = getM365Config,
  configured = isM365Configured,
  createState = createM365Nonce,
  buildAuthUrl = buildM365AuthUrl,
  parseCookies = parseM365Cookies,
  exchangeCode = exchangeM365Code,
  createSession = createM365Session,
  belongsToOwner = sessionBelongsToOwner,
  hasSession = hasM365Session,
  readSession = getM365Session,
  disconnectSession = disconnectM365Session,
  listMessages = listM365Messages,
  listEvents = listM365CalendarEvents,
  listFiles = listM365DriveFiles,
  logError = logSafeError,
} = {}) {
  const m365 = express.Router();

  m365.get("/connect", (req, res) => {
    try {
      if (!configured()) {
        throw new M365ConnectorError(
          "Microsoft 365 връзката не е конфигурирана.",
          503,
          "M365_NOT_CONFIGURED",
        );
      }
      const state = markStartHost(createState(), req.get("host"));
      res.setHeader(
        "Set-Cookie",
        `${STATE_COOKIE}=${state}; Path=/api/m365; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
      );
      const cfg = getConfig();
      res.redirect(buildAuthUrl(cfg, state));
    } catch (error) {
      sendError(res, error);
    }
  });

  m365.get("/callback", async (req, res) => {
    try {
      const owner = ownerId(req);
      if (!owner) {
        throw new M365ConnectorError(
          "Нужен е вход в профила.",
          401,
          "AUTH_REQUIRED",
        );
      }
      const cookies = parseCookies(req.headers.cookie || "");
      const expectedState = String(cookies[STATE_COOKIE] || "");
      const code = String(req.query.code || "");
      const state = String(req.query.state || "");
      if (!code || !state || state !== expectedState) {
        throw new M365ConnectorError(
          "Невалидно или изтекло Microsoft 365 потвърждение.",
          400,
          "INVALID_M365_OAUTH_STATE",
        );
      }
      const tokens = await exchangeCode(code);
      const session = await createSession(tokens, { ownerId: owner });
      res.setHeader("Set-Cookie", [
        `${SESSION_COOKIE}=${session.id}; ${COOKIE_OPTIONS}`,
        `${STATE_COOKIE}=; Path=/api/m365; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      ]);
      return res.redirect("/?m365=connected");
    } catch (error) {
      logError("[M365 OAuth callback]", error);
      res.setHeader(
        "Set-Cookie",
        `${STATE_COOKIE}=; Path=/api/m365; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      );
      return res.redirect("/?m365=error");
    }
  });

  m365.get("/status", async (req, res) => {
    try {
      const owner = ownerId(req);
      if (!owner) {
        throw new M365ConnectorError(
          "Нужен е вход в профила.",
          401,
          "AUTH_REQUIRED",
        );
      }
      const id = sessionCookieId(req, parseCookies);
      const connected = await hasSession(id, { ownerId: owner });
      const session = connected ? await readSession(id, { ownerId: owner }) : null;
      return res.json({
        configured: configured(),
        connected,
        account: connected
          ? {
              displayName: session?.account?.displayName || null,
              userPrincipalName: session?.account?.userPrincipalName || null,
            }
          : null,
      });
    } catch (error) {
      return sendError(res, error);
    }
  });

  m365.post("/disconnect", async (req, res) => {
    try {
      const owner = ownerId(req);
      if (!owner) {
        throw new M365ConnectorError(
          "Нужен е вход в профила.",
          401,
          "AUTH_REQUIRED",
        );
      }
      const id = sessionCookieId(req, parseCookies);
      const connected =
        id && (await belongsToOwner(id, owner))
          ? await disconnectSession(id, { ownerId: owner })
          : false;
      res.setHeader(
        "Set-Cookie",
        `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      );
      return res.json({ connected: false, disconnected: Boolean(connected) });
    } catch (error) {
      return sendError(res, error);
    }
  });

  m365.get("/mail", async (req, res) => {
    try {
      const owner = ownerId(req);
      const id = sessionCookieId(req, parseCookies);
      if (!id || !(await belongsToOwner(id, owner))) {
        throw new M365ConnectorError(
          "Microsoft 365 не е свързан.",
          401,
          "M365_NOT_CONNECTED",
        );
      }
      const items = await listMessages(id, parseLimit(req.query.limit, 10), {
        ownerId: owner,
      });
      return res.json({ messages: items });
    } catch (error) {
      return sendError(res, error);
    }
  });

  m365.get("/calendar", async (req, res) => {
    try {
      const owner = ownerId(req);
      const id = sessionCookieId(req, parseCookies);
      if (!id || !(await belongsToOwner(id, owner))) {
        throw new M365ConnectorError(
          "Microsoft 365 не е свързан.",
          401,
          "M365_NOT_CONNECTED",
        );
      }
      const items = await listEvents(id, parseLimit(req.query.limit, 10), {
        ownerId: owner,
      });
      return res.json({ events: items });
    } catch (error) {
      return sendError(res, error);
    }
  });

  m365.get("/files", async (req, res) => {
    try {
      const owner = ownerId(req);
      const id = sessionCookieId(req, parseCookies);
      if (!id || !(await belongsToOwner(id, owner))) {
        throw new M365ConnectorError(
          "Microsoft 365 не е свързан.",
          401,
          "M365_NOT_CONNECTED",
        );
      }
      const items = await listFiles(id, parseLimit(req.query.limit, 10), {
        ownerId: owner,
      });
      return res.json({ files: items });
    } catch (error) {
      return sendError(res, error);
    }
  });

  return m365;
}

export default createMicrosoft365Router();
