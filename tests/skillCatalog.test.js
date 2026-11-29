import test from "node:test";
import assert from "node:assert/strict";

import {
  buildSkillsContext,
  getSkillCatalog,
  parseSkillMarkdown,
  selectRelevantSkills,
} from "../src/services/skillCatalogService.js";
import { buildAvatarMessages } from "../src/routes/chat.js";

test("loads curated SKILL.md catalog cleanly with valid metadata and bodies", () => {
  const catalog = getSkillCatalog();
  assert.ok(catalog.length >= 14, `expected at least 14 skills, got ${catalog.length}`);
  for (const skill of catalog) {
    assert.ok(skill.id.includes("/"), skill.id);
    assert.ok(skill.specialist, skill.id);
    assert.ok(skill.title, skill.id);
    assert.ok(skill.keywords.length >= 3, skill.id);
    assert.ok(skill.body.length >= 40, skill.id);
  }
});

test("parses frontmatter and markdown body safely", () => {
  const parsed = parseSkillMarkdown(`---
name: sample-skill
specialist: designer
title: Примерен стил
keywords: лого, цвят, шрифт
summary: Кратко описание
---
1. Първа стъпка.
2. Втора стъпка.
`);
  assert.equal(parsed.id, "designer/sample-skill");
  assert.equal(parsed.specialist, "designer");
  assert.equal(parsed.title, "Примерен стил");
  assert.deepEqual(parsed.keywords, ["лого", "цвят", "шрифт"]);
  assert.match(parsed.body, /Първа стъпка/u);
});

test("selects relevant SKILL.md procedures for active specialists or modular avatar roles", () => {
  const artistSkills = selectRelevantSkills({
    specialistIds: ["designer", "artist"],
    message: "Нарисувай илюстрация с киберпънк палитра",
  });
  assert.ok(artistSkills.some((s) => s.id === "artist/illustration-brief"));
  assert.ok(artistSkills.length <= 2);

  const carpenterSkills = selectRelevantSkills({
    specialistIds: ["carpenter"],
    message: "Направи разкрой на кухненски шкаф от ПДЧ 18 мм",
  });
  assert.equal(carpenterSkills[0]?.id, "carpenter/cut-list-mm");

  const none = selectRelevantSkills({
    specialistIds: [],
    message: "Нарисувай картинка",
  });
  assert.deepEqual(none, []);
});

test("buildSkillsContext formats cleanly and reaches buildAvatarMessages", () => {
  const skills = selectRelevantSkills({
    specialistIds: ["programmer"],
    message: "Имам бъг в API функцията, дай план за тест",
  });
  const context = buildSkillsContext(skills);
  assert.match(context, /\[АКТИВНИ УМЕНИЯ \(SKILL\.md\)\]/u);
  assert.match(context, /Безопасен инженерен план/u);

  const [system] = buildAvatarMessages([], [], "Помогни с бъга", { role: "member", displayName: "Иван" }, {
    mode: "chat",
    skillsContext: context,
  });
  assert.match(system.content, /Безопасен инженерен план/u);
});
