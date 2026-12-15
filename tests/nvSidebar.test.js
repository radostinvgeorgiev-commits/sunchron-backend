import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const script = readFileSync(new URL("../public/nv-sidebar.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

function page(url, role = "owner") {
  const dom = new JSDOM(
    `<!doctype html><body data-user-role="${role}">
      <div id="brandAccountBar"></div>
      <button id="newChatBtn"></button>
      <button id="projectsMenuBtn"></button>
      <div id="conversationList">
        <button data-session-id="a" class="conversation active">Първи</button>
        <button data-session-id="b" class="conversation">Втори</button>
      </div>
    </body>`,
    { runScripts: "dangerously", url },
  );
  dom.window.eval(script);
  return dom;
}

test("the left bar has the main buttons and mirrors the recent chats", () => {
  const dom = page("https://cloudaicore.com/");
  const doc = dom.window.document;
  const ids = [...doc.querySelectorAll("#nvRail .nv-rail-main button")].map((node) => node.id);
  assert.deepEqual(ids, ["nvRailNew", "nvRailSearch", "nvRailProjects", "nvRailLibrary", "nvRailConnections", "nvRailPlugins"]);
  assert.equal(doc.getElementById("nvRailProjects").hidden, false);
  const chats = [...doc.querySelectorAll("#nvRailRecent .nv-rail-chat")];
  assert.deepEqual(chats.map((node) => node.textContent), ["Първи", "Втори"]);
  assert.ok(chats[0].classList.contains("active"));
  assert.ok(doc.getElementById("nvRailMenuBtn"), "☰ next to the logo");

  // A chat in the bar presses the original, which app.js listens to.
  let opened = null;
  doc.getElementById("conversationList").addEventListener("click", (event) => {
    opened = event.target.dataset.sessionId;
  });
  chats[1].click();
  assert.equal(opened, "b");

  let newChat = 0;
  doc.getElementById("newChatBtn").addEventListener("click", () => newChat++);
  doc.getElementById("nvRailNew").click();
  assert.equal(newChat, 1);
});

test("Проекти is the owner's and stays off the customers' site", () => {
  assert.equal(page("https://novariumai.com/").window.document.getElementById("nvRailProjects").hidden, true);
  assert.equal(page("https://cloudaicore.com/", "member").window.document.getElementById("nvRailProjects").hidden, true);
});

test("the page loads the bar after the logo bar", () => {
  assert.ok(index.indexOf("/ui-refresh.js") < index.indexOf("/nv-sidebar.js"));
  assert.match(index, /<link rel="stylesheet" href="\/nv-sidebar\.css\?v=/u);
});

test("a folded bar keeps every button's name under its icon", () => {
  const css = readFileSync(new URL("../public/nv-sidebar.css", import.meta.url), "utf8");
  const folded = css.slice(css.indexOf("/* Folded:"), css.indexOf("/* Phone:"));
  assert.ok(folded.length > 0, "the folded rules are there");
  assert.doesNotMatch(folded, /nv-rail-btn span[^{]*\{\s*display:\s*none/u);
  assert.match(folded, /\.nv-rail-btn span\s*\{[^}]*display:\s*block/u);
  // The bar itself narrows too: the opening rule wins on an id, so the folded rule names it the same way.
  assert.match(folded, /body\.nv-rail-folded:has\(#appShell:not\(\[hidden\]\)\) \.nv-rail/u);
});
