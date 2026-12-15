import assert from "node:assert/strict";
import test from "node:test";

import { specialistAsks } from "../src/routes/chat.js";
import { planCapabilities } from "../src/services/agentPlannerService.js";
import { assistantTools, specialistCapabilities } from "../src/services/assistantPresets.js";
import { listMemberSafeCapabilities } from "../src/services/memberCapabilityPolicy.js";

// RADKO 15.12.2026: „Синоптикът говори, но не търси“: the specialists were
// only words for the model; their tools ran only when the words hit the
// detector's list.

test("each specialist names the real tools it may run", () => {
  assert.ok(specialistCapabilities("meteorologist").includes("weather.read"));
  assert.ok(specialistCapabilities("trader").includes("fx.read"));
  assert.ok(specialistCapabilities("trader").includes("market.read"));
  assert.ok(specialistCapabilities("secretary").includes("calendar.read"));
  assert.ok(specialistCapabilities("hiker").includes("weather.read"));
  assert.ok(assistantTools("meteorologist").some((tool) => tool.label === "Прогноза за времето"));
});

test("a real question to a specialist is read by its meaning, small talk is not", () => {
  const meteorologist = { id: "meteorologist" };
  assert.equal(specialistAsks(meteorologist, "kakvo shte e utre v plovdiv"), true);
  assert.equal(specialistAsks(meteorologist, "ще ми трябва ли чадър утре"), true);
  assert.equal(specialistAsks(meteorologist, "здравей"), false);
  assert.equal(specialistAsks(meteorologist, "благодаря!"), false);
  assert.equal(specialistAsks({ id: "custom:abc" }, "ще ми трябва ли чадър утре"), false);
  assert.equal(specialistAsks({ id: "listener" }, "тъжно ми е днес"), false);
  assert.equal(specialistAsks(null, "ще ми трябва ли чадър утре"), false);
});

test("the planner may run the weather, the rates and the markets", async () => {
  let asked = "";
  const plan = await planCapabilities({
    message: "ще ми трябва ли чадър утре в Пловдив",
    geminiApiKey: "",
    openAiApiKey: "",
    vertexReady: true,
    vertexRequest: async ({ input }) => {
      asked = input[0].content;
      return JSON.stringify({
        calls: [
          { capability: "weather.read", request: "времето утре в Пловдив" },
          { capability: "fx.read", request: "курс евро долар" },
          { capability: "market.read", request: "цена на bitcoin" },
        ],
      });
    },
  });
  assert.match(asked, /weather\.read/u);
  const capabilities = (plan.requests || plan).map((request) => request.capability);
  assert.deepEqual(capabilities, ["weather.read", "fx.read", "market.read"]);
});

test("free public data is for every person, not only the owner", () => {
  const safe = listMemberSafeCapabilities();
  for (const capability of ["weather.read", "fx.read", "market.read"]) {
    assert.ok(safe.includes(capability), capability);
  }
});
