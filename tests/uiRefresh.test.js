import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");
const html = read("index.html");

test("header is quiet: language in the profile menu, a new-chat button for phones", () => {
  const header = html.slice(html.indexOf('<header class="chat-toolbar">'), html.indexOf("</header>", html.indexOf('<header class="chat-toolbar">')));
  assert.doesNotMatch(header, /data-language-switch/u);
  assert.match(header, /id="mobileNewChatBtn"/u);
  assert.match(html, /class="profile-language"[\s\S]*?data-language-switch/u);
});

test("composer: microphone icon, '+' menu with file and Council", () => {
  assert.match(html, /id="voiceBtn"[\s\S]*?fa-microphone/u);
  const js = read("ui-refresh.js");
  assert.match(js, /data-plus="file"/u);
  assert.match(js, /data-plus="council"/u);
  assert.match(js, /\$\("imageInput"\)\?\.click\(\)/u);
});

test("Council defaults to Vertex Gemini", () => {
  const picker = html.slice(html.indexOf('id="councilProviderPicker"'), html.indexOf("</fieldset>", html.indexOf('id="councilProviderPicker"')));
  const checked = [...picker.matchAll(/value="([\w-]+)"\s*(checked)?/gu)].filter((m) => m[2]).map((m) => m[1]);
  assert.deepEqual(checked, ["vertex-gemini"]);
});

test("ui-refresh loads after every other stylesheet", () => {
  const links = [...html.matchAll(/<link rel="stylesheet" href="([^"?]+)/gu)].map((m) => m[1]);
  assert.equal(links.at(-1), "/ui-refresh.css");
});

test("the side menu has the person's own things and the + menu stays short", async () => {
  const { readFileSync } = await import("node:fs");
  const js = readFileSync(new URL("../public/ui-refresh.js", import.meta.url), "utf8");
  assert.match(html, /<details id="sidebarMore" class="sidebar-group">/u);
  assert.match(js, /const more = \$\("sidebarMore"\);/u);
  assert.doesNotMatch(js, /mine-group|data-plus="(?:link|community|routines)"/u);
  assert.match(js, /"Отвори профила на аватара", "avatar"/u);
  assert.match(js, /data-plus="causes"/u);
  assert.doesNotMatch(js, /data-plus="(?:avatar|day|week|todos|google|addons|dm)"/u);
  assert.doesNotMatch(html, /id="communityToolbarBtn"/u);
  assert.match(js, /"Отвори чата с хора", "dm"/u);
  assert.match(js, /data-plus="models"/u);
  const menu = js.slice(js.indexOf("menu.innerHTML"), js.indexOf("composer.prepend(menu)"));
  assert.doesNotMatch(menu, /data-plus="(avatar|day|google|causes)"/u);
});

test("Още does not offer duplicate owner panels, but internal controls remain", () => {
  const sidebar = html.match(/<details id="sidebarMore"[\s\S]*?<\/details>/u)?.[0];
  const hooks = html.match(/<div class="tool-hooks" hidden aria-hidden="true">[\s\S]*?<\/div>/u)?.[0];
  assert.ok(sidebar);
  assert.ok(hooks);
  for (const id of ["focusBtn", "workCenterBtn", "permissionsBtn"]) {
    assert.ok(!sidebar.includes(`id="${id}"`));
    assert.ok(hooks.includes(`id="${id}"`));
  }
  assert.match(sidebar, /id="toolsBtn"/u);
  assert.match(sidebar, /id="memoryBtn"/u);
});

test("ordinary accounts do not see the Chat/Work switch", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/ui-refresh.css", import.meta.url), "utf8");
  assert.match(css, /body\[data-user-role="member"\] #interactionModeBar \{ display: none/u);
});

test("workspace cleanup: single new-chat next to mic, + absorbs chat actions, Google-style profile circle, calm busy pulse", () => {
  const js = read("ui-refresh.js");
  const css = read("ui-refresh.css");
  const neon = read("app-neon.css");
  const app = read("app.js");

  // Landing header has one sign-in button and no duplicate small CTA.
  const landingHeader = html.slice(html.indexOf('<header class="landing-header">'), html.indexOf("</header>", html.indexOf('<header class="landing-header">')));
  assert.doesNotMatch(landingHeader, /landing-cta-small/u);

  // New chat moves next to mic; duplicate header/3-dots buttons stay hidden.
  assert.match(js, /voiceBtn\.before\(newChatBtn\)/u);
  assert.match(css, /\.mobile-new-chat \{ display: none !important; \}/u);
  assert.match(css, /#chatOptions \{ display: none !important; \}/u);

  // Chat actions (find, share, export) live inside "+".
  for (const key of ["find", "share", "export"]) {
    assert.match(js, new RegExp(`data-plus="${key}"`, "u"));
  }

  // Equal composer circles include #newChatBtn and owner spend ring.
  assert.match(css, /:is\(#attachBtn, #newChatBtn, #sendBtn\)/u);
  assert.match(css, /#aiSpendRing > summary/u);

  // Projects live in the left sidebar; no duplicate Plugins button there; placeholder is empty; broken voice/like/retry/white cards are hidden.
  assert.match(html, /id="projectsMenuBtn"[\s\S]*?Проекти/u);
  assert.doesNotMatch(html, /id="pluginsMenuBtn"/u);
  assert.match(html, /id="chatInput"[\s\S]*?placeholder=""/u);
  assert.match(css, /\.next-step-card:not\(:has\(\.next-step-confirm\)\),\s*\.media-proposals \{ display: none !important; \}/u);

  // The old profile popup and right rail do not exist; its actions are to the left.
  assert.doesNotMatch(html, /id="rightRail(?:Toggle|Btn)?"/u);
  const more = html.match(/<details id="sidebarMore"[\s\S]*?<\/details>/u)?.[0];
  const order = ["sidebarPluginsBtn", "webPanelBtn", "sidebarLogoutBtn"];
  for (const id of [...order, "profileStatusBtn", "myDataBtn", "projectsMenuBtn"]) {
    assert.ok(more?.includes(`id="${id}"`), id);
  }
  assert.ok(order.every((id, i) => !i || more.indexOf(id) > more.indexOf(order[i - 1])));
  const header = html.match(/<header class="chat-toolbar">[\s\S]*?<\/header>/u)?.[0];
  assert.ok(header);
  assert.doesNotMatch(header, /chatModeBtn|workModeToolbarBtn|liveVoiceMenuBtn|communityToolbarBtn|webPanelBtn/u);
  const composer = html.match(/<div class="chat-input-area">[\s\S]*?<\/div>/u)?.[0];
  assert.match(composer, /id="liveVoiceMenuBtn"/u);
  assert.match(composer, /id="workModeToolbarBtn"/u);

  // Calm neon working breathe only while busy.
  assert.match(app, /getElementById\("chat-container"\)\?\.classList\.toggle\("is-busy", isBusy\)/u);
  assert.match(neon, /@keyframes nv-working-breathe/u);
  assert.match(neon, /#chat-container\.chatPanel\.is-busy::before/u);
});
