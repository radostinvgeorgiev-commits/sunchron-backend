// Owner-scoped routes for Т. 29 (1-click ChatGPT/Gemini archive preview)
// and Т. 32 (Personal Robots templates, creation and toggling).
// Fail-closed: ownerId comes strictly from req.owner.memoryOwnerId.
import express from "express";
import { parseExternalArchive } from "../services/archiveImportParserService.js";
import {
  listRobotTemplates,
  createUserRobot,
  listUserRobots,
  toggleUserRobot,
} from "../services/personalRobotsService.js";

function requireOwnerId(req, res) {
  const ownerId =
    typeof req.owner?.memoryOwnerId === "string"
      ? req.owner.memoryOwnerId.trim()
      : "";
  if (!ownerId) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  return ownerId;
}

export function createImportAndRobotsRouter({
  rateLimiter = null,
} = {}) {
  const router = express.Router();
  if (typeof rateLimiter === "function") router.use(rateLimiter);

  router.post("/import/preview", (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const raw = req.body?.archive ?? req.body?.data;
    if (raw === undefined || raw === null) {
      return res.status(400).json({ error: "archive payload is required" });
    }
    try {
      const result = parseExternalArchive(raw, {
        source: typeof req.body?.source === "string" ? req.body.source : undefined,
        existingFacts: Array.isArray(req.body?.existingFacts)
          ? req.body.existingFacts
          : [],
      });
      res.json({
        ownerId,
        previewOnly: true,
        ...result,
      });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Invalid archive format" });
    }
  });

  router.get("/robots/templates", (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    res.json({ items: listRobotTemplates() });
  });

  router.get("/robots", (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    res.json({ items: listUserRobots(ownerId) });
  });

  router.post("/robots", (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    try {
      const robot = createUserRobot(ownerId, {
        templateId:
          typeof req.body?.templateId === "string" ? req.body.templateId : "",
        name: typeof req.body?.name === "string" ? req.body.name : undefined,
        schedule:
          typeof req.body?.schedule === "string" ? req.body.schedule : undefined,
      });
      res.status(201).json({ robot });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Could not create robot" });
    }
  });

  router.patch("/robots/:id", (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const robotId = typeof req.params?.id === "string" ? req.params.id.trim() : "";
    if (!robotId) {
      return res.status(400).json({ error: "robot id is required" });
    }
    try {
      const robot = toggleUserRobot(ownerId, robotId, Boolean(req.body?.enabled));
      if (!robot) return res.status(404).json({ error: "Robot not found" });
      res.json({ robot });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Could not update robot" });
    }
  });

  return router;
}

export default createImportAndRobotsRouter;
