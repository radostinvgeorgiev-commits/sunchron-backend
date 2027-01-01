import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const script = readFileSync(new URL("../public/nv-sidebar.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

async function page(url, role = "owner") {
  const dom = new JSDOM(`<!doctype html><body data-user-role="${role}">
      <div id="brandAccountBar"></div><button id="newChatBtn"></button>
    </body>`, { runScripts: "dangerously", url });
  const opened = [];
  dom.window.NovariumV2 = { openSheet: (name) => opened.push(name), showChat: () => opened.push("chat") };
  dom.window.eval(script);
  if (dom.window.document.readyState === "loading") await new Promise((resolve) => dom.window.document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  return { dom, opened };
}

test("one rail has the four primary sections; New/History/Search are one header set", async () => {
  const { dom, opened } = await page("https://cloudaicore.com/");
  const doc = dom.window.document;
  const ids = [...doc.querySelectorAll("#nvRail .nv-rail-main button")].map((node) => node.id);
  assert.deepEqual(ids, ["nvRailChat", "nvRailProjects", "nvRailDay", "nvRailMore"]);
  assert.deepEqual([...doc.querySelectorAll("#nvChatActions button")].map((node) => node.id), ["nvRailPeople", "nvRailNew", "nvRailAll", "nvRailSearch"]);
  assert.equal(doc.querySelectorAll("#nvRailNew, #nvRailAll, #nvRailSearch").length, 3);
  let newChat = 0;
  doc.getElementById("newChatBtn").addEventListener("click", () => newChat++);
  for (const id of [...ids, "nvRailPeople", "nvRailNew", "nvRailAll", "nvRailSearch"]) doc.getElementById(id).click();
  await Promise.resolve();
  assert.deepEqual(opened, ["chat", "projects", "day", "more", "people", "chat", "history", "search"]);
  assert.equal(newChat, 1);
  for (const button of doc.querySelectorAll("#nvRail button, #nvChatActions button")) assert.ok(button.getAttribute("aria-label"));
});

test("owner controls do not appear in the primary navigation", async () => {
  for (const [site, role] of [["https://novariumai.com/", "owner"], ["https://cloudaicore.com/", "member"]]) {
    const { dom } = await page(site, role);
    const doc = dom.window.document;
    assert.equal(doc.querySelector(".nv-rail-owner"), null);
    assert.equal(doc.querySelector("#nvRailControl"), null);
    assert.equal(doc.querySelectorAll("#nvRailProjects").length, 1);
    doc.getElementById("nvRailProjects").click();
  }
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

test("conversation menu's header stacking context beats neon direct chat children", () => {
  const css = readFileSync(new URL("../public/nv-sidebar.css", import.meta.url), "utf8");
  const neon = readFileSync(new URL("../public/app-neon.css", import.meta.url), "utf8");
  assert.match(neon, /#appShell #chat-container\.chatPanel > \*\s*\{[^}]*z-index: 1/u);
  assert.match(css, /#appShell #chat-container\.chatPanel > #brandAccountBar\s*\{[^}]*z-index: 45/u);
});
