import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { listPersonalSkills } from "../src/services/personalSkillRegistry.js";
import { previewConsumerAssistantTask } from "../src/services/consumerAssistantOrchestrator.js";
import { open } from "../public/v2/specialists.mjs";

test("visible avatar composer task handoff loads personal chooser only, leaves draft/model alone, prepares no automatic run", async () => {
  const dom = new JSDOM(
    readFileSync(new URL("../public/index.html", import.meta.url), "utf8"),
    {
      runScripts: "outside-only",
      url: "https://novarium.test/",
    },
  );
  const w = dom.window;
  const prior = {
    document: globalThis.document,
    fetch: globalThis.fetch,
    matchMedia: globalThis.matchMedia,
    MutationObserver: globalThis.MutationObserver,
  };
  const calls = [];
  const fixtures = listPersonalSkills();
  const task = fixtures.find((x) => x.id === "secretary/draft-file");
  const reply = (data) => ({ ok: true, json: async () => data });
  const fakeFetch = async (path, opts = {}) => {
    calls.push({
      path,
      method: opts.method || "GET",
      data: opts.body ? JSON.parse(opts.body) : null,
    });
    if (path === "/api/personal-skills")
      return reply({ skills: [task], jobs: [], workerConfigured: false });
    if (path.endsWith("/assistant/preview"))
      return reply({ proposal: previewConsumerAssistantTask("fixture-owner", JSON.parse(opts.body)) });
    if (path.endsWith("/assistant/prepare"))
      return reply({
        job: {
          id: "b".repeat(64),
          skillId: task.id,
          status: "ready",
          schedule: "manual",
          nextRunAt: null,
        },
      });
    return reply({ items: [{ id: "fixture-model", label: "Fixture model" }] });
  };
  Object.assign(globalThis, {
    document: w.document,
    fetch: fakeFetch,
    matchMedia: () => ({ matches: true }),
    MutationObserver: w.MutationObserver,
  });
  w.fetch = fakeFetch;
  w.localStorage.setItem("novariumChatModel", "fixture-model");
  let opening;
  w.NovariumV2 = {
    openSheet(name, options) {
      assert.equal(name, "specialists");
      return (opening = open(
        { openSheet() {}, closeMobileMenu() {} },
        { ...options, fetchImpl: fakeFetch },
      ));
    },
  };
  try {
    w.document.documentElement.dataset.ui = "v2";
    w.eval(
      readFileSync(new URL("../public/ui-refresh.js", import.meta.url), "utf8"),
    );
    const input = w.document.getElementById("chatInput");
    input.value = "unsent message";
    const button = w.document.querySelector(
      ".composer-pickers #composerAvatarTaskBtn",
    );
    assert.ok(button);
    button.click();
    await opening;
    const sheet = w.document.querySelector(".v2-panel");
    assert.equal(sheet.hidden, false);
    assert.equal(
      sheet.querySelector("[data-v2-specialist-category]").hidden,
      true,
    );
    assert.ok(sheet.querySelector("[data-v2-personal-skill]"));
    assert.deepEqual(
      calls.filter((x) => x.path.startsWith("/api/")).map((x) => x.path),
      ["/api/personal-skills"],
    );
    assert.equal(
      calls.some(
        (x) => x.path === "/chat/assistants" || x.path === "/api/library",
      ),
      false,
    );
    assert.equal(input.value, "unsent message");
    assert.equal(w.localStorage.getItem("novariumChatModel"), "fixture-model");
    Array.from(sheet.querySelectorAll("button"))
      .find((x) => x.textContent === "Подготви лична задача")
      .click();
    const form = sheet.querySelector("form");
    form.elements.recipient.value = "fixture@example.invalid";
    form.elements.subject.value = "Fixture";
    form.elements.purpose.value = "Draft only";
    form.dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      calls.filter((x) => x.method === "POST").map((x) => x.path),
      ["/api/personal-skills/assistant/preview"],
    );
    assert.match(form.querySelector("[role='status']").textContent, /Няма създадена задача/u);
    const approve = Array.from(form.querySelectorAll("button")).find(x => x.textContent.startsWith("Потвърди и подготви"));
    assert.equal(approve.hidden, false);
    approve.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const posts = calls.filter((x) => x.method === "POST");
    assert.deepEqual(posts.map((x) => x.path), ["/api/personal-skills/assistant/preview", "/api/personal-skills/assistant/prepare"]);
    assert.equal(posts[1].data.confirmed, true);
    assert.deepEqual(posts[1].data.input, posts[0].data.input);
    assert.equal(posts[1].data.idempotencyKey, posts[0].data.idempotencyKey);
    assert.equal(posts[1].data.previewDigest, previewConsumerAssistantTask("fixture-owner",posts[0].data).previewDigest);
    assert.match(
      form.querySelector("[role='status']").textContent,
      /Моят ден/u,
    );
    assert.equal(input.value, "unsent message");
  } finally {
    Object.assign(globalThis, prior);
    dom.window.close();
  }
});
