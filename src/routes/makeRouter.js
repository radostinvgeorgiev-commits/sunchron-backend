import express from "express";

import { MakeMcpError } from "../services/makeMcpClient.js";
import {
  disconnectMake,
  finishMakeConnection,
  getMakeConnectionStatus,
  startMakeConnection,
} from "../services/makeOAuthService.js";
import { logSafeError } from "../utils/safeLogging.js";

// The owner's own Make connection for the pilot. Mounted behind sign-in; the
// account comes only from the verified session.
export function createMakeRouter({ options } = {}) {
  const router = express.Router();
  const handle = (work) => async (req, res) => {
    const ownerId = req.owner?.memoryOwnerId;
    if (req.owner?.role !== "owner" || !ownerId) {
      return res.status(403).json({ error: "Пилотът с Make е само за собственика." });
    }
    try {
      return await work(ownerId, req, res);
    } catch (error) {
      logSafeError("[Make connection]", error);
      const known = error instanceof MakeMcpError;
      return res.status(known ? error.status : 500).json({
        error: known ? error.message : "Make временно не е достъпен.",
        code: known ? error.code : "MAKE_MCP_ERROR",
      });
    }
  };
  router.get("/connect", handle(async (ownerId, _req, res) =>
    res.redirect(await startMakeConnection(ownerId, options))));
  router.get("/callback", handle(async (ownerId, req, res) => {
    await finishMakeConnection(ownerId, { code: req.query.code, state: req.query.state }, options);
    return res.redirect("/?make=connected");
  }));
  router.get("/status", handle(async (ownerId, _req, res) =>
    res.json(await getMakeConnectionStatus(ownerId, options))));
  router.post("/disconnect", handle(async (ownerId, _req, res) => {
    await disconnectMake(ownerId, options);
    return res.json({ connected: false });
  }));
  return router;
}
