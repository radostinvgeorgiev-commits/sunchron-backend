import assert from "node:assert/strict";
import test from "node:test";

import { detectCapabilityRequests } from "../src/routes/chat.js";
import { planCapabilities } from "../src/services/agentPlannerService.js";
import { isVagueCodeTask } from "../src/services/vagueCodeTask.js";

// Live 15.12.2026: „napravi zadacha v github da opravim neshto na saita“
// became a Copilot issue with only these words. A task with no „what“ is
// asked about (#865), never assigned.

test("a code task with no „what“ is vague, a named thing is not", () => {
  assert.equal(isVagueCodeTask("napravi zadacha v github da opravim neshto na saita"), true);
  assert.equal(isVagueCodeTask("Направи задача в GitHub да оправим нещо на сайта"), true);
  assert.equal(isVagueCodeTask("Направи задача в GitHub: бутонът „Изтегли разговора“ дава alert"), false);
  assert.equal(isVagueCodeTask("Направи задача в GitHub да оправим лявата лента на телефон"), false);
  assert.equal(isVagueCodeTask("Направи задача в GitHub за issue #870"), false);
});

test("the tool detector assigns no Copilot task for a vague ask", () => {
  const vague = detectCapabilityRequests("Направи задача в GitHub да оправим нещо на сайта");
  assert.ok(!vague.some((request) => request.capability === "code.copilot-task"));
});

test("the planner drops a Copilot task for a vague ask", async () => {
  const plan = await planCapabilities({
    message: "napravi zadacha v github da opravim neshto na saita",
    geminiApiKey: "",
    openAiApiKey: "",
    vertexReady: true,
    vertexRequest: async () =>
      JSON.stringify({ calls: [{ capability: "code.copilot-task", request: "fix something" }] }),
  });
  const requests = plan.requests || plan;
  assert.ok(!requests.some((request) => request.capability === "code.copilot-task"));
});

test("a vague ask is not answered with a GitHub read either", async () => {
  const message = "napravi zadacha v github da opravim neshto na saita";
  assert.ok(!detectCapabilityRequests(message).some((request) => request.capability.startsWith("code.")));
  const plan = await planCapabilities({
    message,
    geminiApiKey: "",
    openAiApiKey: "",
    vertexReady: true,
    vertexRequest: async () => JSON.stringify({ calls: [{ capability: "code.read", request: "last commit" }] }),
  });
  const requests = plan.requests || plan;
  assert.ok(!requests.some((request) => request.capability.startsWith("code.")));
});

test("a check in GitHub with „нещо“ still reads GitHub", async () => {
  for (const message of ["Провери в GitHub дали нещо е поправено", "proveri v github dali neshto e opraveno"]) {
    const plan = await planCapabilities({
      message,
      geminiApiKey: "",
      openAiApiKey: "",
      vertexReady: true,
      vertexRequest: async () => JSON.stringify({ calls: [{ capability: "code.read", request: message }] }),
    });
    const requests = plan.requests || plan;
    assert.ok(requests.some((request) => request.capability === "code.read"), message);
  }
});
