import express from "express";

import {
  computeAvatarGameState,
  DEFAULT_CAUSE_OPTIONS,
} from "../services/avatarGameService.js";
import { appendAvatarProfileFact } from "../services/avatarLearningService.js";
import {
  AVATAR_PROFILE_FIELDS,
  AVATAR_UPGRADE_LIMITS,
  AvatarProfileError,
  listAvatarUpgradeRoles,
} from "../services/avatarProfileService.js";

export function createAvatarProfileRouter({ service }) {
  const router = express.Router();
  const fail = (res, error, fallback) =>
    error instanceof AvatarProfileError
      ? res.status(error.status).json({ error: error.message, code: error.code })
      : res.status(503).json({ error: fallback, code: "AVATAR_PROFILE_UNAVAILABLE" });

  const payload = (profile) => ({
    profile,
    fields: AVATAR_PROFILE_FIELDS,
    roles: listAvatarUpgradeRoles(),
    limits: AVATAR_UPGRADE_LIMITS,
    game: computeAvatarGameState(profile),
    defaultCauses: DEFAULT_CAUSE_OPTIONS,
  });

  router.get("/", async (req, res) => {
    try {
      res.json(payload(await service.read(req.owner?.memoryOwnerId)));
    } catch (error) {
      fail(res, error, "Профилът не може да се зареди.");
    }
  });
  router.put("/", async (req, res) => {
    try {
      res.json(
        payload(await service.save(req.owner?.memoryOwnerId, req.body?.profile ?? req.body)),
      );
    } catch (error) {
      fail(res, error, "Профилът не беше записан.");
    }
  });
  // Explicit 1-click "Да, запомни" from chat: appends one approved fact to the
  // person's own avatar profile without erasing existing notes.
  router.post("/learn", async (req, res) => {
    try {
      const ownerId = req.owner?.memoryOwnerId;
      const current = await service.read(ownerId);
      const next = appendAvatarProfileFact(current, {
        field: req.body?.field,
        fact: req.body?.fact,
      });
      res.json(payload(await service.save(ownerId, next)));
    } catch (error) {
      fail(res, error, "Фактът не беше запазен в профила.");
    }
  });
  return router;
}
