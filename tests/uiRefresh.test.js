import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");
const html = read("index.html");
const refresh = read("ui-refresh.js");
const splitCss = read("pr6-split-screen.css");

test("the public page has one message, two entry actions, three cards and the requested footer", () => {
  const header = html.match(/<header class="landing-header">[\s\S]*?<\/header>/u)?.[0];
  const footer = html.match(/<footer class="landing-footer">[\s\S]*?<\/footer>/u)?.[0];
  assert.ok(header);
  assert.ok(footer);
  assert.match(html, /<h1 id="publicTitle">[\s\S]*?NovariumAI/u);
  assert.match(html, /data-open-auth="start">Започни безплатно/u);
  assert.match(header, /data-open-auth="signin">Вход/u);
  for (const label of ["Как помни", "Провери глава", "Цени", "Плъгини", "Въпроси"]) {
    assert.match(header, new RegExp(`>${label}<`, "u"));
  }
  assert.match(html, /class="landing-info-cards"[\s\S]*?<article>[\s\S]*?<article>[\s\S]*?<article>/u);
  assert.deepEqual([...footer.matchAll(/href="([^"]+)"/gu)].map((match) => match[1]), [
    "/privacy", "/terms", "/help#contact", "/help#merchant", "/transparency", "/plans", "/partners.html",
  ]);
  assert.doesNotMatch(splitCss, /\.landing-(?:panels|nav|kicker)\s*\{[\s\S]*?display:\s*none/u);
});

test("the composer plus menu exposes only the requested creation actions", () => {
  const menu = refresh.slice(refresh.indexOf("menu.innerHTML"), refresh.indexOf("composer.prepend(menu)"));
  const actions = [...menu.matchAll(/data-plus="([^"]+)"/gu)].map((match) => match[1]);
  assert.deepEqual(actions, ["file", "task", "reminder", "compare-documents", "draft", "draw", "video", "meeting", "open-panel"]);
  assert.match(refresh, /SynchronTaskJournal\?\.openTask\(\)/u);
  assert.match(refresh, /SynchronTaskJournal\?\.openReminder\(\)/u);
  assert.match(refresh, /data-plus="draw"[\s\S]*?novarium:draw-image/u);
  assert.match(refresh, /data-plus="video"[\s\S]*?novarium:make-video/u);
  assert.match(refresh, /data-plus="open-panel"[\s\S]*?NovariumWorkspace\?\.open\(\)/u);
});

test("the split workspace keeps chat, right panel and a keyboard-operable divider together", () => {
  assert.match(html, /<section class="chatPanel" id="chat-container">[\s\S]*?<\/section>\s*<div[\s\S]*?id="workspaceDivider"[\s\S]*?<\/div>\s*<aside class="workspace-panel" id="workspacePanel"/u);
  assert.match(html, /role="separator"[\s\S]*aria-orientation="vertical"[\s\S]*tabindex="0"/u);
  assert.match(html, /id="dataDrawer"[\s\S]*id="dataDrawerBody"/u);
  assert.match(read("web-panel.js"), /workspace\.append\(panel\)/u);
  assert.match(read("split-screen.js"), /ArrowLeft[\s\S]*ArrowRight/u);
  assert.match(read("split-screen.js"), /novariumWorkspaceWidth/u);
  assert.match(splitCss, /grid-template-columns: var\(--nv-left\) minmax\(240px, 1fr\) 6px/u);
});

test("mobile uses Chat and Panel switches without placing the composer under the workspace", () => {
  assert.match(html, /data-mobile-pane="chat"[\s\S]*Чат[\s\S]*data-mobile-pane="panel"[\s\S]*Панел/u);
  assert.match(splitCss, /@media \(max-width: 653px\)/u);
  assert.match(splitCss, /data-mobile-pane="panel"\] #chat-container\s*\{\s*display: none/u);
  assert.match(splitCss, /data-mobile-pane="chat"\] #workspacePanel\s*\{\s*display: none/u);
  assert.match(splitCss, /env\(safe-area-inset-bottom\)/u);
  assert.match(html, /id="manifest\.webmanifest"|href="\/manifest\.webmanifest"/u);
});

test("navigation has eight unique module groups and user menu keeps profile, plans, privacy and logout", () => {
  const sidebar = html.match(/<nav class="sidebar-nav" id="sidebarMore"[\s\S]*?<\/nav>/u)?.[0];
  const profile = html.match(/<div id="profileActions"[\s\S]*?<\/div>/u)?.[0];
  assert.ok(sidebar);
  assert.ok(profile);
  assert.equal((sidebar.match(/class="sidebar-group"/gu) || []).length, 8);
  for (const label of [
    "Аватар &amp; Плъгини", "Задачи &amp; Ден", "Памет &amp; Файлове",
    "Мрежа &amp; Обаждания", "Медия", "Магазин &amp; Каузи",
    "Проекти &amp; Код &amp; Терминал", "Браузър &amp; Връзки",
  ]) assert.equal(sidebar.split(label).length - 1, 1, label);
  for (const id of ["focusBtn", "memoryBtn", "connectionsBtn", "imagesBtn", "sidebarPluginsBtn", "projectsMenuBtn", "codeMenuBtn", "webPanelBtn"]) {
    assert.equal((html.match(new RegExp(`id="${id}"`, "gu")) || []).length, 1, id);
  }
  assert.match(profile, /id="profileStatusBtn"[\s\S]*Профил/u);
  assert.match(profile, /href="\/plans"/u);
  assert.match(profile, /href="\/privacy"/u);
  assert.match(profile, /id="sidebarLogoutBtn"[\s\S]*Изход/u);
});

test("composer has one plus, one microphone, model/advice and send; new chat stays in navigation", () => {
  const composer = html.match(/<div class="chat-input-area">([\s\S]*?)<\/div>/u)?.[1];
  assert.ok(composer);
  for (const id of ["attachBtn", "liveVoiceMenuBtn", "councilModeBtn", "sendBtn"]) {
    assert.match(composer, new RegExp(`id="${id}"`, "u"));
  }
  assert.doesNotMatch(composer, /id="newChatBtn"|id="voiceBtn"|id="talkBtn"|id="workModeToolbarBtn"/u);
  assert.match(refresh, /Keep the new-chat action in navigation/u);
  assert.match(html, /id="newChatBtn"/u);
});

test("Council defaults to Vertex Gemini and the split styles load last", () => {
  const picker = html.slice(html.indexOf('id="councilProviderPicker"'), html.indexOf("</fieldset>", html.indexOf('id="councilProviderPicker"')));
  const checked = [...picker.matchAll(/value="([\w-]+)"\s*(checked)?/gu)].filter((match) => match[2]).map((match) => match[1]);
  assert.deepEqual(checked, ["vertex-gemini"]);
  const links = [...html.matchAll(/<link rel="stylesheet" href="([^"?]+)/gu)].map((match) => match[1]);
  assert.equal(links.at(-1), "/pr6-split-screen.css");
});
