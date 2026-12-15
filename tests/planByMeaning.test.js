import assert from "node:assert/strict";
import test from "node:test";

import { asksForSomething, shouldUseAgentPlanner } from "../src/services/agentPlannerService.js";

// Live 15.12.2026 (342ecad): „колко е доларът към еврото днес“ and „kakvo imam
// v kalendara utre i kakvi zadachi imam“ ran no tool, because only known
// words started the planner. A real question is now read by its meaning.

test("a real question in plain words, Cyrillic or Latin, is planned", () => {
  for (const message of [
    "колко е доларът към еврото днес",
    "kolko e dolara kum evroto dnes",
    "kakvo imam v kalendara utre i kakvi zadachi imam",
    "ще вали ли утре в Бургас",
    "намери ми добър сервиз във Варна",
    "Обясни какво е река.",
  ]) {
    assert.equal(shouldUseAgentPlanner(message, []), true, message);
  }
});

test("small talk and a very long text are not planned by meaning", () => {
  for (const message of ["Как си днес?", "как си", "благодаря много", "добро утро", "здравей", "ок", "супер, давай", "Какво можеш?", "What tools can you use?"]) {
    assert.equal(asksForSomething(message), false, message);
  }
  assert.equal(asksForSomething(`какво мислиш ${"дума ".repeat(400)}`), false);
});
