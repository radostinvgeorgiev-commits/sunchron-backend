import test from "node:test";
import assert from "node:assert/strict";
import { ASSISTANT_PRESETS, resolveAssistantPreset } from "../src/services/assistantPresets.js";
import { getSkillCatalog } from "../src/services/skillCatalogService.js";

test("all 30 specialists have SKILL.md coverage and strict domain boundary + handoff directory", () => {
  const catalog = getSkillCatalog();
  const coveredSpecialists = new Set(catalog.map((s) => s.specialist));
  assert.ok(ASSISTANT_PRESETS.length >= 30, `Expected >= 30 specialists, got ${ASSISTANT_PRESETS.length}`);

  for (const preset of ASSISTANT_PRESETS) {
    assert.ok(coveredSpecialists.has(preset.id), `Missing SKILL.md for specialist: ${preset.id}`);
    const resolved = resolveAssistantPreset(preset.id);
    assert.ok(resolved, `Failed to resolve preset: ${preset.id}`);
    assert.match(resolved.instruction, /СТРОГИ ГРАНИЦИ НА СПЕЦИАЛНОСТТА/);
    assert.match(resolved.instruction, /НЕ я изпълнявай/);
    assert.match(resolved.instruction, /Налични специалисти в NovariumAI:/);
  }
});
