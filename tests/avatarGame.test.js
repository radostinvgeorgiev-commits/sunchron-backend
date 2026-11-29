import test from "node:test";
import assert from "node:assert/strict";

import {
  AVATAR_LEVELS,
  AVATAR_MISSIONS,
  computeAvatarGameState,
  DEFAULT_CAUSE_OPTIONS,
} from "../src/services/avatarGameService.js";
import { normalizeAvatarProfile } from "../src/services/avatarProfileService.js";

test("empty avatar starts at level 1 with 0 closed-loop stars", () => {
  const state = computeAvatarGameState(normalizeAvatarProfile({}));
  assert.equal(state.closedLoopOnly, true);
  assert.equal(state.level, 1);
  assert.equal(state.levelTitle, "Нов аватар");
  assert.equal(state.stars, 0);
  assert.equal(state.completedCount, 0);
  assert.equal(state.totalMissions, AVATAR_MISSIONS.length);
  assert.equal(state.nextLevelStars, 40);
  assert.equal(state.progressPercent, 0);
  assert.ok(DEFAULT_CAUSE_OPTIONS.length >= 4);
});

test("completing avatar setup, modules, and cause unlocks levels and bonus stars", () => {
  const mid = computeAvatarGameState(
    normalizeAvatarProfile({
      about: "Мария, дизайнер",
      baseRole: "designer",
      addedRoles: ["artist"],
      preferredCauseId: "education-children",
      preferredCauseTitle: "Образование и деца",
    }),
  );
  // 20 (about) + 30 (baseRole) + 25 (first module) + 30 (cause) = 105 stars -> Level 3 (80..120)
  assert.equal(mid.stars, 105);
  assert.equal(mid.level, 3);
  assert.equal(mid.levelTitle, "Личен помощник");
  assert.equal(mid.nextLevelStars, 120);
  assert.equal(mid.cause.id, "education-children");
  assert.equal(mid.cause.title, "Образование и деца");

  const full = computeAvatarGameState(
    normalizeAvatarProfile({
      about: "Мария",
      style: "Кратко",
      limits: "Питай преди изпращане",
      baseRole: "designer",
      addedRoles: ["artist", "marketing", "coach"],
      preferredCauseId: "nature-animals",
      preferredCauseTitle: "Природа и животни",
    }),
  );
  assert.equal(full.completedCount, AVATAR_MISSIONS.length);
  assert.equal(full.level, AVATAR_LEVELS[AVATAR_LEVELS.length - 1].level);
  assert.equal(full.nextLevelStars, null);
  assert.equal(full.progressPercent, 100);
});
