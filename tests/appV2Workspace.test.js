import assert from "node:assert/strict";
import test from "node:test";

import { JSDOM } from "jsdom";

// The v2 layout on a computer (public/v2/workspace.mjs): the sections on top
// of the sidebar, a folded "История", "Моят аватар" above the chat, chat links
// in the internal browser, and agent requests that wait for the person.
const dom = new JSDOM(
  `<!doctype html><html data-ui="v2"><body>
    <div id="appShell">
      <aside id="sidebar">
        <div class="sidebar-brand"></div>
        <div class="sidebar-section">
          <div class="conversation-heading"><span>История</span>
            <button id="searchChatsBtn" type="button"></button></div>
          <input id="conversationSearch" hidden />
          <div id="conversationList"></div>
        </div>
        <nav id="sidebarMore"></nav>
      </aside>
      <section id="chat-container">
        <div id="chatMessages"><a id="out" href="https://www.wikipedia.org/">x</a>
          <a id="local" href="http://localhost:8080/">y</a></div>
        <div class="composer-wrap"><textarea id="chatInput"></textarea></div>
      </section>
    </div>
    <nav class="v2-tabbar"></nav>
  </body></html>`,
  { url: "https://novariumai.com/?ui=v2" },
);
const { window } = dom;
let wide = true;
window.matchMedia = () => ({
  get matches() {
    return wide;
  },
  addEventListener() {},
});
const opened = [];
window.NovariumWebPanel = {
  canOpen: (url) => /^https:\/\/[^/]+\.[a-z]{2,}\//u.test(String(url)),
  openUrl: (url) => {
    opened.push(url);
    return true;
  },
};
globalThis.document = window.document;
globalThis.matchMedia = window.matchMedia;
globalThis.NovariumWebPanel = window.NovariumWebPanel;

const workspace = await import("../public/v2/workspace.mjs");
const events = [];
const sheets = [];
const context = {
  dispatch: (name) => events.push(name),
  openSheet: async (name) => sheets.push(name),
};
workspace.setup(context);
const $ = (selector) => window.document.querySelector(selector);

test("the four sections sit at the top of the sidebar on a computer", () => {
  assert.equal($(".v2-tabbar").previousElementSibling, $(".sidebar-brand"));
  assert.equal($(".v2-tabbar").getAttribute("aria-orientation"), "vertical");
});

test("История is folded until pressed, and opens for a search", () => {
  const section = $("#conversationList").closest(".sidebar-section");
  const toggle = $("[data-v2-history-toggle]");
  assert.equal(section.dataset.v2History, "folded");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  toggle.click();
  assert.equal(section.dataset.v2History, "open");
  toggle.click();
  assert.equal(section.dataset.v2History, "folded");
  $("#searchChatsBtn").click();
  assert.equal(section.dataset.v2History, "open");
});

test("Моят аватар is shown above the chat and opens the avatar", () => {
  const chip = $("#chat-container > .v2-chat-head [data-v2-avatar]");
  assert.equal(chip.textContent, "Моят аватар");
  chip.click();
  assert.deepEqual(events.splice(0), ["novarium:avatar-profile"]);
});

test("a public link in the chat opens on the right, others as before", () => {
  const click = (id, init = {}) => {
    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    $(id).dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(click("#out"), true);
  assert.deepEqual(opened.splice(0), ["https://www.wikipedia.org/"]);
  assert.equal(click("#out", { ctrlKey: true }), false);
  assert.equal(click("#local"), false);
  wide = false;
  assert.equal(click("#out"), false, "a phone keeps its own way");
  wide = true;
  assert.deepEqual(opened, []);
});

test("an agent request opens nothing until the person presses Отвори", async () => {
  assert.equal(await workspace.propose({ panel: "nothing" }, context), false);
  assert.equal(
    await workspace.propose({ url: "http://localhost:8080/" }, context),
    false,
  );
  assert.equal($("[data-v2-propose]"), null);

  const refused = workspace.propose({ panel: "media" }, context);
  const bar = $("[data-v2-propose]");
  assert.equal(bar.nextElementSibling, $(".composer-wrap"));
  assert.match(bar.textContent, /Медия/u);
  assert.deepEqual(events, []);
  bar.querySelector('[data-v2-propose-answer="no"]').click();
  assert.equal(await refused, false);
  assert.deepEqual(events, []);
  assert.equal($("[data-v2-propose]"), null);

  // A newer request replaces an older one, which counts as refused.
  const older = workspace.propose({ panel: "day" }, context);
  const newer = workspace.propose(
    { url: "https://www.wikipedia.org/", label: "<b>Уики</b>" },
    context,
  );
  assert.equal(await older, false);
  assert.equal(window.document.querySelectorAll("[data-v2-propose]").length, 1);
  assert.equal($("[data-v2-propose] strong").textContent, "<b>Уики</b>");
  assert.equal($("[data-v2-propose] b"), null);
  $('[data-v2-propose-answer="yes"]').click();
  assert.equal(await newer, true);
  assert.deepEqual(opened.splice(0), ["https://www.wikipedia.org/"]);

  window.document.dispatchEvent(
    new window.CustomEvent("novarium:agent-open", { detail: { panel: "day" } }),
  );
  $('[data-v2-propose-answer="yes"]').click();
  await Promise.resolve();
  assert.deepEqual(sheets, ["day"]);
  const connections = workspace.propose({ panel: "connections" }, context);
  assert.deepEqual(sheets, ["day"]);
  $('[data-v2-propose-answer="yes"]').click();
  assert.equal(await connections, true);
  assert.deepEqual(sheets, ["day", "connections"]);
});
