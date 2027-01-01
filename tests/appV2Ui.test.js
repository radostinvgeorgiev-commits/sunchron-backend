import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { JSDOM } from "jsdom";

const css = readFileSync(
  new URL("../public/app-v2.css", import.meta.url),
  "utf8",
);
const script = readFileSync(
  new URL("../public/app-v2.js", import.meta.url),
  "utf8",
);
const more = readFileSync(
  new URL("../public/v2/more.mjs", import.meta.url),
  "utf8",
);
const index = readFileSync(
  new URL("../public/index.html", import.meta.url),
  "utf8",
);
const rail = readFileSync(
  new URL("../public/nv-sidebar.js", import.meta.url),
  "utf8",
);

test("app-v2.css stays one small stylesheet", () => {
  assert.ok(
    statSync(new URL("../public/app-v2.css", import.meta.url)).size < 30 * 1024,
  );
});

test("app-v2.css has no gradients and keeps colours in the tokens", () => {
  assert.doesNotMatch(css, /gradient\s*\(/iu);
  const rules = css.slice(css.indexOf("/* ---------- Base"));
  assert.doesNotMatch(
    rules,
    /#[0-9a-f]{3,8}\b/iu,
    "a colour outside the tokens",
  );
  assert.doesNotMatch(rules, /\brgba?\(/iu, "a colour outside the tokens");
});

test("app-v2.css defines the four themes and Старши режим", () => {
  for (const theme of ["day", "gold", "minimal"]) {
    assert.match(
      css,
      new RegExp(`html\\[data-ui="v2"\\]\\[data-theme="${theme}"\\]`, "u"),
    );
  }
  assert.match(
    css,
    /html\[data-ui="v2"\] \{\s*\/\* Night \(default, "cosmos"\) \*\//u,
  );
  assert.match(
    css,
    /html\[data-ui="v2"\]\[data-senior-mode="true"\] \{[^}]*--v2-tap: 56px/u,
  );
});

test("every app-v2.css rule only applies when v2 is on", () => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const selectors = [...withoutComments.matchAll(/(^|[}{;])\s*([^{}@;]+)\{/gu)]
    .map((match) => match[2].trim())
    .filter((selector) => selector && !/^(from|to|\d+%)$/u.test(selector));
  assert.ok(selectors.length > 10);
  for (const group of selectors) {
    for (const selector of group.split(",")) {
      assert.match(selector.trim(), /^html\[data-ui="v2"\]/u, selector);
    }
  }
});

test("the page loads the v2 shell deferred, without its stylesheet", () => {
  assert.match(index, /<script src="\/app-v2\.js\?v=[^"]+" defer><\/script>/u);
  assert.doesNotMatch(
    index,
    /app-v2\.css/u,
    "the stylesheet is added only when v2 is on",
  );
  assert.doesNotMatch(index, /v2\/more\.mjs/u, "„Още“ is loaded on demand");
});

function run(url, stored = {}) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body><textarea id=chatInput></textarea></body></html>",
    {
      url,
      runScripts: "outside-only",
    },
  );
  for (const [key, value] of Object.entries(stored))
    dom.window.localStorage.setItem(key, value);
  dom.window.eval(script);
  return dom.window;
}

test("the unified interface is always ON even with ?ui=classic or legacy storage", () => {
  const window = run("https://novariumai.com/");
  assert.equal(window.document.documentElement.dataset.ui, "v2");
  assert.ok(window.document.querySelector('link[href^="/app-v2.css"]'));
  assert.equal(window.document.querySelectorAll(".v2-tab").length, 0);
  assert.equal(typeof window.NovariumV2.openSheet, "function");

  const classic = run("https://novariumai.com/?ui=classic", {
    novariumUi: "classic",
  });
  assert.equal(classic.document.documentElement.dataset.ui, "v2");
  assert.equal(classic.document.querySelectorAll(".v2-tab").length, 0);
  assert.ok(classic.document.querySelector('link[href^="/app-v2.css"]'));
  assert.doesNotMatch(more, /Класически изглед|v2Classic/u);
});

test("Моят ден, Хора, Услуги, История и Плъгини are sheets loaded only when pressed", () => {
  const window = run("https://novariumai.com/?ui=v2");
  assert.deepEqual(
    [...window.NovariumV2.modules],
    ["day", "projects", "connections", "people", "more", "ownerTools", "avatar", "memory", "specialists", "history", "search", "trust", "workspace"],
  );
  for (const name of [
    "day",
    "people",
    "more",
    "specialists",
    "history",
    "search",
    "trust",
  ]) {
    assert.match(
      script,
      new RegExp(`${name}: \\(\\) => import\\(\`/v2/${name}\\.mjs`, "u"),
    );
  }
  assert.doesNotMatch(
    index,
    /\/modules\//u,
    "the community modules are not loaded with the page",
  );
});

test("Общност opens the actual unified community instead of loading preview modules", () => {
  const people = readFileSync(new URL("../public/v2/people.mjs", import.meta.url), "utf8");
  for (const route of ["novarium:dm","novarium:community","novarium:media"]) {
    assert.ok(people.includes(route), route);
  }
  assert.doesNotMatch(people, /createSheet|innerHTML|\/modules\//u);
  const community = readFileSync(new URL("../public/community.js", import.meta.url), "utf8");
  for (const [id,label] of [["feed","Мрежа"],["chat","Чат"],["media","Медия"],["market","Пазар"],["services","Услуги"]]) {
    assert.ok(community.includes(`["${id}", "${label}",`), label);
  }
});
test("Моят ден gathers the day plan, tasks, reminders and routines", () => {
  const day = readFileSync(
    new URL("../public/v2/day.mjs", import.meta.url),
    "utf8",
  );
  for (const piece of [
    "novarium:daily-plan",
    "novarium:todos",
    "focusBtn",
    "novarium:routines",
    "/api/todos",
    "/api/reminders",
    "/api/routines",
  ]) {
    assert.ok(day.includes(piece), piece);
  }
});

test("„Услуги“ only fires existing events and is a module of its own", () => {
  assert.match(more, /^export function open\(context\)/mu);
  for (const event of [...more.matchAll(/event: "(novarium:[a-z-]+)"/gu)].map(
    (match) => match[1],
  )) {
    const handled = [
      "app.js",
      "community.js",
      "causes.js",
      "knowledge-files.js",
      "compare.js",
      "avatar-profile.js",
      "daily-plan.js",
      "routines.js",
      "meeting.js",
      "draw-image.js",
      "avatar-link.js",
      "daily-quiz.js",
      "dm.js",
      "ui-refresh.js",
      "prompt-tools.js",
    ].some((file) => {
      try {
        return readFileSync(
          new URL(`../public/${file}`, import.meta.url),
          "utf8",
        ).includes(`"${event}"`);
      } catch {
        return false;
      }
    });
    assert.ok(handled, `${event} has no listener`);
  }
  for (const file of [
    "public/v2/more.mjs",
    "public/v2/history.mjs",
    "public/v2/day.mjs",
    "public/v2/people.mjs",
    "public/v2/sheet.mjs",
    "public/v2/workspace.mjs",
    "public/web-panel.js",
    "public/app-v2.js",
  ]) {
    const check = spawnSync(process.execPath, ["--check", file], {
      encoding: "utf8",
    });
    assert.equal(check.status, 0, check.stderr);
  }
});

test("„Още“ has secondary destinations; chat history/search and connections stay canonical", () => {
  assert.match(more, /sheet: "avatar"/u);
  assert.match(more, /options: \{ skillsOnly: true \}/u);
  assert.match(more, /options: \{ advisorOnly: true \}/u);
  assert.match(readFileSync(new URL("../public/v2/day.mjs", import.meta.url), "utf8"), /openSheet\("ownerTools"\)/u);
  assert.match(more, /novarium:knowledge-files/u);
  assert.match(more, /novarium:avatar-profile/u);
  assert.doesNotMatch(more, /section: "channels"/u); // Channels are in People, not a second preview route.
  assert.doesNotMatch(more, /sheet: "(?:history|search|day)"/u);
  assert.doesNotMatch(more, /profileStatusBtn|sidebarLogoutBtn|"\/plans"|"\/privacy"|clickId: "toolsBtn"|clickId: "connectionsBtn"/u);
  assert.match(more, /createNavigationSheet\("Профил"\)/u);
  assert.match(index, /id="profileToolsBtn"/u);
  assert.match(index, /id="profileConnectionsBtn"/u);
  assert.match(index, /id="toolsBtn"/u);
  assert.match(index, /id="connectionsBtn"/u);
  assert.match(readFileSync(new URL("../public/v2/owner-access.mjs", import.meta.url), "utf8"), /document.body.dataset.userRole === "owner"/u);
  assert.match(rail, /id: "nvRailMore"/u);
  assert.match(more, /sheet: "connections"/u);
  assert.match(more, /clickId: "profileToolsBtn"/u);
  assert.match(more, /clickId: "profileConnectionsBtn"/u);
});

test("„Още“ opens Център за доверие as a screen of its own; Търсене is in the left bar", () => {
  assert.match(more, /sheet: "trust"/u);
  for (const sheet of ["search", "trust"]) {
    assert.match(
      script,
      new RegExp(`${sheet}: \\(\\) => import\\(\`/v2/${sheet}\\.mjs`, "u"),
    );
  }
  assert.match(rail, /openSheet\("search"/u);
});

test("mobile Community has senior-mode token-sized width and height", () => {
  const sidebarCss = readFileSync(new URL("../public/nv-sidebar.css", import.meta.url), "utf8");
  const rule = sidebarCss.match(/#nvChatActions #nvRailPeople\s*\{([^}]+)\}/u)?.[1];
  assert.ok(rule);
  assert.match(rule, /flex:\s*0 0 var\(--v2-tap, 44px\)/u);
  assert.match(rule, /min-width:\s*var\(--v2-tap, 44px\)/u);
  assert.match(rule, /min-height:\s*var\(--v2-tap, 44px\)/u);
});

test("Profile settings survives its original bubbling click and still closes outside", async () => {
  const dom = new JSDOM(index, { url: "https://novariumai.com/", runScripts: "outside-only" });
  const w = dom.window;
  const previous = new Map();
  for (const [name, value] of Object.entries({
    document: w.document, MutationObserver: w.MutationObserver,
    location: w.location, matchMedia: () => ({ matches: true }),
  })) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    w.document.documentElement.dataset.ui = "v2";
    w.document.body.dataset.userRole = "member";
    w.document.getElementById("appShell").hidden = false;
    w.fetch = async () => ({ ok: false });
    w.eval(readFileSync(new URL("../public/ui-refresh.js", import.meta.url), "utf8"));
    const { open } = await import("../public/v2/more.mjs?profile-settings-regression");
    const sheet = open({ closeMobileMenu() {}, openSheet() {}, dispatch() {} });
    const settings = Array.from(sheet.querySelectorAll("button")).find(b => b.textContent === "Настройки на профила");
    settings.click();
    const menu = w.document.getElementById("brandAccountMenu");
    const logo = w.document.getElementById("brandAccountBtn");
    assert.equal(sheet.hidden, true);
    assert.equal(menu.hidden, false);
    assert.equal(logo.getAttribute("aria-expanded"), "true");
    for (const id of ["profileStatusBtn", "themeSwitcher", "seniorModeBtn", "sidebarLogoutBtn"]) {
      assert.ok(menu.querySelector("#" + id));
    }
    assert.ok(menu.querySelector('a[href="/plans"]'));
    assert.ok(menu.querySelector('a[href="/privacy"]'));
    assert.ok(menu.querySelector("#profileToolsBtn").hidden);
    assert.ok(menu.querySelector("#profileConnectionsBtn").hidden);
    w.document.body.click();
    assert.equal(menu.hidden, true);
    assert.equal(logo.getAttribute("aria-expanded"), "false");
  } finally {
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test("on a computer the left bar scrolls once and its menu is never boxed in", () => {
  // pr6-split-screen.css boxes #sidebarMore with three IDs; the v2 rule must
  // carry the same IDs and more to win.
  assert.match(
    css,
    /html\[data-ui="v2"\] #appShell > #sidebar > #sidebarMore \{\s*flex: 0 0 auto;[^}]*overflow: visible;/u,
  );
  assert.match(css, /#appShell > #sidebar > \* \{\s*flex-shrink: 0;/u);
  assert.match(
    css,
    /#appShell > #sidebar::-webkit-scrollbar \{\s*width: 6px;/u,
  );
  assert.match(css, /scrollbar-color: var\(--v2-border\) transparent;/u);
  assert.match(css, /#appShell\.nv-left-folded > #sidebar > \.sidebar-brand/u);
});

test("the old neon variables take the theme tokens in v2", () => {
  for (const [name, token] of [
    ["--nv-text", "--v2-text"],
    ["--nv-card", "--v2-surface"],
    ["--nv-violet", "--v2-accent"],
    ["--nv-cyan", "--v2-accent"],
    ["--nv-line", "--v2-border"],
  ]) {
    assert.match(css, new RegExp(`${name}: var\\(${token}\\);`, "u"));
  }
});

test("the Council offers every working engine and all 5 simultaneously", () => {
  const values = [
    ...index.matchAll(/name="councilProvider"\s+value="([a-z-]+)"/gu),
  ].map((match) => match[1]);
  assert.deepEqual(values, [
    "vertex-gemini",
    "vertex-open",
    "gemini-api",
    "claude",
    "grok",
    "openai",
    "deepseek",
  ]);
  assert.match(index, /Избери до 5 двигателя.*до 6 единици/u);
});
