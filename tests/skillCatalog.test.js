import test from "node:test";
import assert from "node:assert/strict";

import { ASSISTANT_PRESETS } from "../src/services/assistantPresets.js";
import {
  buildSkillsContext,
  getSkillCatalog,
  parseSkillMarkdown,
  selectRelevantSkills,
} from "../src/services/skillCatalogService.js";
import { buildAvatarMessages } from "../src/routes/chat.js";

test("loads curated SKILL.md catalog cleanly with 24/24 specialist coverage", () => {
  const catalog = getSkillCatalog();
  assert.ok(catalog.length >= 24, `expected at least 24 skills, got ${catalog.length}`);
  const coveredSpecialists = new Set(catalog.map((skill) => skill.specialist));
  for (const preset of ASSISTANT_PRESETS) {
    assert.ok(
      coveredSpecialists.has(preset.id),
      `missing SKILL.md for specialist "${preset.id}" (${preset.label})`,
    );
  }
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

test("standard Agent Skills string metadata preserves existing curated procedure semantics", () => {
  const skill = parseSkillMarkdown(`---
name: "sample-skill"
description: "Standard description: when to use"
license: MIT
allowed-tools: Bash(*)
metadata:
  novarium-specialist: "secretary"
  novarium-title: "Example title"
  novarium-summary: "Same legacy summary: exact"
  novarium-keywords: "draft, email, text"
  novarium-tools: "mail.read"
  novarium-executor: "secretary/draft-file"
  novarium-version: "1"
  arbitrary-tools: "code.write"
---
Procedure only.
`);
  assert.equal(skill.id, "secretary/sample-skill");
  assert.equal(skill.description, "Standard description: when to use");
  assert.equal(skill.summary, "Same legacy summary: exact");
  assert.deepEqual(skill.tools, ["mail.read"]);
  assert.equal(skill.executor, "secretary/draft-file");
  assert.equal(skill.executionMode, "procedure");
  const standardOnly = parseSkillMarkdown("corrupt"); // not an import API
  assert.deepEqual(standardOnly.tools, []);
  const descriptive = parseSkillMarkdown(`---
name: plain-skill
description: "Description without local authority"
allowed-tools: code.write
metadata:
  tools: code.write
  executor: code/write
---
Text.
`);
  assert.equal(descriptive.summary, "Description without local authority");
  assert.deepEqual(descriptive.tools, []);
  assert.equal(descriptive.executor, null);
});

test("curated avatar skills expose nonempty standard descriptions and match registered executable mappings", async () => {
  const { listPersonalSkills } = await import("../src/services/personalSkillRegistry.js");
  const catalog = getSkillCatalog();
  for (const skill of catalog) {
    assert.ok(skill.description.trim() && skill.description.length <= 1024, skill.id);
    assert.ok(skill.executionMode === "procedure");
  }
  assert.deepEqual(listPersonalSkills().map(s => s.id).sort(), catalog.filter(s => s.executor).map(s => s.executor).sort());
});
