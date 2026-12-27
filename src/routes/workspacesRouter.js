import express from "express";

import {
  loadWorkspaceState,
  saveWorkspaceState,
  saveWorkspaceMemoryMode,
  workspacePreferenceView,
  WorkspaceStateError,
} from "../services/workspaceStateService.js";
import { isWorkCenterRequest } from "../middleware/ownerWorkCenter.js";
import { logSafeError } from "../utils/safeLogging.js";

function ownerId(req) {
  return req.owner?.memoryOwnerId || "";
}

function sendError(res, error) {
  if (error instanceof WorkspaceStateError) {
    return res.status(error.status).json({
      error: error.message,
      code: error.code,
    });
  }
  logSafeError("[Workspaces] Unexpected failure", error);
  return res.status(503).json({
    error: "Работната област временно не е достъпна.",
    code: "WORKSPACE_STATE_UNAVAILABLE",
  });
}

export function createWorkspacesRouter({
  load = loadWorkspaceState,
  save = saveWorkspaceState,
  saveMemoryMode = saveWorkspaceMemoryMode,
} = {}) {
  const router = express.Router();

  const preferenceOnly = (req) => req.owner?.role === "owner" && !isWorkCenterRequest(req);
  const memoryModeOnly = (body) => {
    const keys = (value) => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
    if (keys(body).join() !== "state" || keys(body.state).join() !== "preferences" || keys(body.state.preferences).join() !== "memoryMode") {
      throw new WorkspaceStateError("Само настройката на паметта е достъпна тук.", 403, "WORKSPACE_PREFERENCE_ONLY");
    }
    const mode = body.state.preferences.memoryMode;
    if (!["confirm", "disabled", "automatic"].includes(mode)) throw new WorkspaceStateError("Невалидна настройка на паметта.", 400, "WORKSPACE_PREFERENCE_INVALID");
    return mode;
  };
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/preferences", async (req, res) => {
    try { return res.json(workspacePreferenceView(await load(ownerId(req)))); }
    catch (error) { return sendError(res, error); }
  });
  const putPreference = async (req, res) => {
    try { return res.json(await saveMemoryMode(ownerId(req), memoryModeOnly(req.body))); }
    catch (error) { return sendError(res, error); }
  };
  router.put("/preferences", putPreference);
  router.get("/", async (req, res) => {
    try {
      const result = await load(ownerId(req));
      return res.json(preferenceOnly(req) ? workspacePreferenceView(result) : result);
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.put("/", async (req, res) => {
    if (preferenceOnly(req)) return putPreference(req, res);
    try {
      return res.json(await save(ownerId(req), req.body?.state, { preserveMemoryMode: req.owner?.role === "owner" }));
    } catch (error) {
      return sendError(res, error);
    }
  });

  return router;
}

export default createWorkspacesRouter();
