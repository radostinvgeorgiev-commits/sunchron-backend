import test from "node:test";
import assert from "node:assert/strict";

import {
  appendAvatarProfileFact,
  detectAvatarLearningSuggestion,
} from "../src/services/avatarLearningService.js";
import { normalizeAvatarProfile } from "../src/services/avatarProfileService.js";

test("detects personal facts, style, goals, habits, and limits without duplicates", () => {
  const empty = normalizeAvatarProfile({});

  const about = detectAvatarLearningSuggestion("Здравей, работя като дизайнер в Пловдив.", empty);
  assert.equal(about?.field, "about");
  assert.match(about?.fact || "", /работя като дизайнер/u);

  const style = detectAvatarLearningSuggestion("Отговаряй ми кратко и директно.", empty);
  assert.equal(style?.field, "style");

  const goal = detectAvatarLearningSuggestion("Целта ми е да отворя собствено студио до есента.", empty);
  assert.equal(goal?.field, "goals");

  const habit = detectAvatarLearningSuggestion("Ставам в 6:30 всяка сутрин.", empty);
  assert.equal(habit?.field, "habits");

  const limit = detectAvatarLearningSuggestion("Никога не пращай имейли без да ме питаш.", empty);
  assert.equal(limit?.field, "limits");

  // Already remembered -> no duplicate prompt.
  const duplicate = detectAvatarLearningSuggestion(
    "Отговаряй ми кратко и директно.",
    normalizeAvatarProfile({ style: "Отговаряй ми кратко и директно" }),
  );
  assert.equal(duplicate, null);

  // Never suggests learning secrets or URLs.
  assert.equal(
    detectAvatarLearningSuggestion("Казвам се Иван https://example.com/secret", empty),
    null,
  );
});

test("appendAvatarProfileFact appends cleanly without erasing existing text", () => {
  const base = normalizeAvatarProfile({ about: "Дизайнер от София" });
  const next = appendAvatarProfileFact(base, {
    field: "about",
    fact: "Занимавам се с 3D и уеб",
  });
  assert.equal(next.about, "Дизайнер от София\nЗанимавам се с 3D и уеб");

  // Duplicate append is a safe no-op.
  const again = appendAvatarProfileFact(next, {
    field: "about",
    fact: "Занимавам се с 3D и уеб",
  });
  assert.equal(again.about, next.about);

  assert.throws(() => appendAvatarProfileFact(base, { field: "unknown", fact: "тест" }), {
    code: "AVATAR_LEARN_FIELD_INVALID",
  });
});
