import assert from "node:assert/strict";
import test from "node:test";

import { specialistCapabilities } from "../src/services/assistantPresets.js";
import { getSkillCatalog, parseSkillMarkdown, skillToolsFor } from "../src/services/skillCatalogService.js";
import { listPersonalSkills } from "../src/services/personalSkillRegistry.js";

// RADKO 15.12.2026: „Първо 3 специалиста докрай“ — the Синоптик, the Секретар
// and the Трейдър each have a skill that names the real tools it runs.

test("a skill's tools, source and license are read from its header", () => {
  const skill = parseSkillMarkdown(
    "---\nname: demo\ntools: weather.read, places.search, not a tool, x\nsource: https://example.test/skill\nlicense: MIT\n---\nBody",
    { specialist: "meteorologist" },
  );
  assert.deepEqual([...skill.tools], ["weather.read", "places.search"]);
  assert.equal(skill.source, "https://example.test/skill");
  assert.equal(skill.license, "MIT");
});

test("a skill without tools has none", () => {
  const skill = parseSkillMarkdown("---\nname: plain\n---\nBody", { specialist: "coach" });
  assert.deepEqual([...skill.tools], []);
});

test("the three specialists' skills carry their real tools", () => {
  const catalog = getSkillCatalog();
  assert.ok(skillToolsFor("meteorologist", catalog).includes("weather.read"));
  const secretary = skillToolsFor("secretary", catalog);
  for (const tool of ["calendar.read", "mail.read", "todos.read", "todos.add"]) {
    assert.ok(secretary.includes(tool), `secretary lacks ${tool}`);
  }
  const trader = skillToolsFor("trader", catalog);
  assert.ok(trader.includes("fx.read") && trader.includes("market.read"));
  assert.deepEqual(skillToolsFor("", catalog), []);
});

test("a specialist runs both its own tools and its skills' tools, once each", () => {
  const secretary = specialistCapabilities("secretary");
  assert.ok(secretary.includes("todos.add"));
  assert.equal(new Set(secretary).size, secretary.length);
  assert.ok(specialistCapabilities("meteorologist").includes("weather.read"));
  assert.ok(specialistCapabilities("trader").includes("market.read"));
});

test("skills adapted from GitHub name their source and MIT license", () => {
  const adapted = getSkillCatalog().filter((skill) => skill.source && !skill.executor);
  assert.ok(adapted.length >= 2);
  for (const skill of adapted) assert.match(skill.license, /^MIT\b/u, skill.name);
});

test("specialist procedures name real capabilities; local workflows link to a registered executable", () => {
  const catalog = getSkillCatalog();
  const registered = new Map(listPersonalSkills().map((workflow) => [workflow.id, workflow]));
  for (const skill of catalog) {
    if (skill.executor) {
      const workflow = registered.get(skill.executor);
      assert.ok(workflow?.tools.length, `${skill.id} has no registered workflow handler`);
      assert.equal(workflow.specialist, skill.specialist);
      assert.equal(workflow.version, skill.version);
      assert.ok(skill.source && skill.license);
      assert.deepEqual([...skill.tools], workflow.capabilities);
    } else if (specialistCapabilities(skill.specialist).length) {
      assert.ok(skill.tools.length, `${skill.specialist}/${skill.name} names no tools`);
    }
  }
});
