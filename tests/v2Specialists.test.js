import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  TOP_SPECIALIST_IDS,
  MARKETPLACE_CTA,
  specialistDisclaimer,
  formatToolsDetail,
  filterSpecialists,
  partitionSpecialists,
  fetchSpecialists,
} from "../public/v2/specialists.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_PATH = path.join(ROOT, "public", "v2", "specialists.mjs");

test("specialists.mjs avoids innerHTML and hardcoded hex colours", () => {
  const source = fs.readFileSync(SOURCE_PATH, "utf8");
  assert.equal(/\binnerHTML\b/.test(source), false, "must not use innerHTML");
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, "must not hardcode colours");
});

test("TOP_SPECIALIST_IDS lists the 8 golden specialists", () => {
  assert.equal(TOP_SPECIALIST_IDS.length, 8);
  assert.deepEqual(TOP_SPECIALIST_IDS, [
    "lawyer",
    "accountant",
    "business",
    "programmer",
    "marketing",
    "teacher",
    "translator",
    "doctor",
  ]);
});

test("specialistDisclaimer returns lawyer & doctor notices with 112 and marketplace CTA", () => {
  const lawyer = specialistDisclaimer("lawyer");
  assert.ok(lawyer);
  assert.match(lawyer.text, /адвокат/);
  assert.equal(lawyer.marketplaceCta, MARKETPLACE_CTA);
  assert.equal(lawyer.emergencyNumber, null);

  const doctor = specialistDisclaimer("doctor");
  assert.ok(doctor);
  assert.match(doctor.text, /112/);
  assert.equal(doctor.marketplaceCta, MARKETPLACE_CTA);
  assert.equal(doctor.emergencyNumber, "112");

  assert.equal(specialistDisclaimer("programmer"), null);
  assert.equal(specialistDisclaimer("__proto__"), null);
});

test("filterSpecialists and partitionSpecialists search by label, hint, and tools", () => {
  const sample = [
    { id: "chef", label: "Готвач", hint: "Рецепти", tools: [{ label: "Карти" }] },
    { id: "lawyer", label: "Юрист", hint: "Договори", tools: [{ label: "Google Drive" }] },
    { id: "programmer", label: "Програмист", hint: "Код", tools: [{ label: "Паметта на проекта" }] },
  ];

  const { top, rest } = partitionSpecialists(sample);
  assert.deepEqual(
    top.map((i) => i.id),
    ["lawyer", "programmer"],
  );
  assert.deepEqual(
    rest.map((i) => i.id),
    ["chef"],
  );

  assert.equal(filterSpecialists(sample, "договори").length, 1);
  assert.equal(filterSpecialists(sample, "google drive")[0].id, "lawyer");
  assert.equal(filterSpecialists(sample, "несъществуващ").length, 0);
  assert.match(formatToolsDetail(sample[1]), /Договори · Google Drive/);
});

test("fetchSpecialists handles ok, non-ok, and network errors safely", async () => {
  const okItems = await fetchSpecialists(async () => ({
    ok: true,
    json: async () => ({ items: [{ id: "lawyer", label: "Юрист" }] }),
  }));
  assert.equal(okItems.length, 1);

  const badItems = await fetchSpecialists(async () => ({ ok: false }));
  assert.equal(badItems, null);

  const errItems = await fetchSpecialists(async () => {
    throw new Error("network down");
  });
  assert.equal(errItems, null);
});

test("specialists sheet wires into prompt-tools, composer label and mobileNewChatBtn", () => {
  const specSrc = fs.readFileSync(SOURCE_PATH, "utf8");
  const promptToolsSrc = fs.readFileSync(
    path.join(ROOT, "public", "prompt-tools.js"),
    "utf8",
  );
  assert.doesNotMatch(specSrc, /assistantSelect/u);
  assert.match(specSrc, /novarium:select-assistant/u);
  assert.match(promptToolsSrc, /novarium:select-assistant/u);
  assert.match(promptToolsSrc, /mobileNewChatBtn/u);
  assert.match(promptToolsSrc, /avatar-composer-label/u);
});

test("lawyer requires legal disclaimer and teacher forbids raw LaTeX", async () => {
  const { resolveAssistantPreset } = await import(
    "../src/services/assistantPresets.js"
  );
  const lawyer = resolveAssistantPreset("lawyer");
  assert.match(lawyer.instruction, /обща информация, а не официален правен съвет/u);
  const teacher = resolveAssistantPreset("teacher");
  assert.match(teacher.instruction, /LaTeX/u);
  assert.match(teacher.instruction, /a² \+ b² = c²/u);
});
