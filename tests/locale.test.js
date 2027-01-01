import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { replyLanguageInstruction } from "../src/config/replyLanguage.js";

const readPublic = (file) =>
  readFile(new URL(`../public/${file}`, import.meta.url), "utf8");
const [english, locale, landing, plans, plansScript] = await Promise.all(
  ["locale-en.js", "locale.js", "index.html", "plans.html", "plans.js"].map(
    readPublic,
  ),
);

async function render(
  html,
  {
    path = "/",
    browserLanguage = "en-US",
    saved,
    runPlans = false,
    failCatalog = false,
  } = {},
) {
  const dom = new JSDOM(html, {
    url: `https://cloudaicore.com${path}`,
    runScripts: "outside-only",
  });
  const { window } = dom;
  Object.defineProperty(window.navigator, "language", {
    value: browserLanguage,
  });
  if (saved) window.localStorage.setItem("novarium-language", saved);
  window.fetch = async (endpoint) => {
    if (endpoint.startsWith("/locales/")) {
      if (failCatalog) return { ok: false };
      return {
        ok: true,
        json: async () => JSON.parse(await readPublic(endpoint.slice(1))),
      };
    }
    return { ok: false, status: 401 };
  };
  window.eval(english);
  window.eval(locale);
  if (runPlans) window.eval(plansScript);
  await window.NovariumLocale.ready;
  return dom;
}

test("chat shortcuts open panels in the chosen language and leave normal chat alone", async () => {
  const uiRefresh = await readPublic("ui-refresh.js");
  for (const [language, profile, peopleChat] of [
    ["bg", "Отвори профила на аватара", "Отвори чата с хора"],
    ["en", "Open the avatar profile", "Open the people chat"],
    ["de", "Öffne das Avatarprofil", "Öffne den Chat mit anderen"],
  ]) {
    const { window } = await render(landing, { path: `/?lang=${language}` });
    try {
      window.eval(uiRefresh);
      const events = [];
      window.NovariumV2 = { openSheet: name => events.push(name) };
      window.document.addEventListener("novarium:avatar-profile", () => events.push("profile"));
      window.document.addEventListener("novarium:dm", () => events.push("chat"));
      const send = (detail) => window.document.dispatchEvent(
        new window.CustomEvent("novarium:chat-shortcut", { detail, cancelable: true }),
      );
      assert.equal(send(profile), false);
      assert.equal(send(peopleChat), false);
      assert.equal(send(language === "bg" ? "Кой съм аз" : "Who am I"), true);
      assert.equal(send(language === "bg" ? "Отвори проектите" : "Open projects"), false);
      assert.equal(send(language === "bg" ? "Отвори свързаните приложения" : "Open connected apps"), false);
      assert.equal(send("Как да отворя проектите?"), true);
      assert.deepEqual(events, ["profile", "chat", "projects", "connections"]);
      delete window.NovariumV2;
      assert.equal(send("Отвори проектите"), true);
    } finally {
      window.close();
    }
  }
});

test("lazy avatar navigation builds the Projects, My Day, Profile and Connected apps UI in the selected language", async () => {
  for (const [language, labels] of Object.entries({
    en: ["Projects", "Projects and tasks", "Owner workspace", "Manage projects", "Work and control center",
      "Refresh tasks", "Personal checklist", "Work tasks and reminders", "Routines", "Avatar AI tasks",
      "Personal skills and results", "My day", "Show my day", "My week", "Calendar",
      "Account", "Data", "Memory", "Avatar and settings", "Connected apps", "Account settings",
      "Connections and permissions", "Tools and permissions", "Connected AI assistants", "Close",
      "Control center", "Work and system", "Work center"],
    bg: ["Проекти", "Проекти и задачи", "Работно пространство на собственика", "Управлявай проектите", "Работа и контролен център",
      "Обнови задачите", "Лични отметки", "Работни задачи и напомняния", "Рутини", "AI задачи на аватара",
      "Лични умения и резултати", "Моят ден", "Покажи деня ми", "Моята седмица", "Календар",
      "Профил", "Данни", "Памет", "Аватар и настройки", "Свързани приложения", "Настройки на профила",
      "Връзки и разрешения", "Инструменти и разрешения", "Свързани AI асистенти", "Затвори",
      "Контролен център", "Работа и система", "Работен център"],
  })) {
    const { window } = await render(landing, { path: `/?lang=${language}` });
    const doc = window.document;
    const previous = new Map();
    const requests = [];
    const fixtureFetch = async path => {
      requests.push(path);
      return { ok: true, json: async () => path === "/api/personal-skills" ? { skills: [], jobs: [] } : { items: [] } };
    };
    for (const [name, value] of Object.entries({
      document: doc, MutationObserver: window.MutationObserver, location: window.location,
      matchMedia: () => ({ matches: true }), NovariumLocale: window.NovariumLocale, fetch: fixtureFetch,
    })) {
      previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    try {
      doc.documentElement.dataset.ui = "v2";
      doc.body.dataset.userRole = "owner";
      doc.getElementById("appShell").hidden = false;
      doc.getElementById("projectsMenuBtn").hidden = false;
      const day = await import(`../public/v2/day.mjs?navigation-locales-${language}`);
      const more = await import(`../public/v2/more.mjs?navigation-locales-${language}`);
      const actions = [];
      const context = {
        closeMobileMenu() {}, openSheet(name) { actions.push(name); }, dispatch(name) { actions.push(name); },
      };
      for (const id of ["projectsMenuBtn", "googleCalendarBtn", "profileToolsBtn", "profileConnectionsBtn"])
        doc.getElementById(id).addEventListener("click", () => actions.push(id));
      const text = (element, selector) => [...element.querySelectorAll(selector)].map(e => e.textContent.trim());
      const button = (sheet, label) => [...sheet.querySelectorAll(".v2-sheet-label")].find(node => node.firstChild.textContent === label)?.closest("button");
      const checkButton = (sheet, label) => assert.ok(button(sheet, label), `${language}: ${label}`);
      const projects = await day.openProjects(context);
      assert.equal(projects.getAttribute("aria-label"), labels[0]);
      const owner = projects.querySelector("[data-v2-project-owner]");
      assert.equal(owner.hidden, false);
      for (const label of [labels[1], labels[2], labels[9], labels[10]]) assert.ok(text(projects, "h3").includes(label), label);
      for (const label of labels.slice(3, 9)) checkButton(projects, label);
      assert.equal(projects.querySelector(".v2-sheet-close").getAttribute("aria-label"), labels[24]);
      button(projects, labels[3]).click();
      button(projects, labels[4]).click();
      const ownerTools = more.openOwnerTools(context);
      assert.equal(ownerTools.getAttribute("aria-label"), labels[25]);
      assert.ok(text(ownerTools, "h3").includes(labels[26]));
      checkButton(ownerTools, labels[27]);
      doc.body.dataset.userRole = "member";
      await day.openProjects(context);
      assert.equal(owner.hidden, true);
      // Direct activation must not get past the owner gate in member mode.
      button(projects, labels[3]).click();
      button(projects, labels[4]).click();
      assert.equal(more.openOwnerTools(context), undefined);
      const daily = day.open(context);
      assert.equal(daily.getAttribute("aria-label"), labels[11]);
      assert.ok(text(daily, "h3").includes(labels[11]));
      for (const label of labels.slice(12, 15)) checkButton(daily, label);
      button(daily, labels[14]).click();
      const profile = more.open(context);
      assert.equal(profile.getAttribute("aria-label"), labels[15]);
      for (const label of [labels[16], labels[18]]) assert.ok(text(profile, "h3").includes(label));
      for (const label of [labels[17], labels[19], labels[20]]) checkButton(profile, label);
      button(profile, labels[19]).click();
      const connections = more.openConnectedApps(context);
      assert.equal(connections.getAttribute("aria-label"), labels[19]);
      assert.ok(text(connections, "h3").includes(labels[21]));
      for (const label of labels.slice(22, 24)) checkButton(connections, label);
      button(connections, labels[22]).click();
      button(connections, labels[23]).click();
      assert.deepEqual(actions, ["projectsMenuBtn", "ownerTools", "googleCalendarBtn", "connections", "profileToolsBtn", "profileConnectionsBtn"]);
      assert.ok(requests.every(path => ["/api/todos", "/api/reminders", "/api/routines", "/api/task-runs", "/api/personal-skills"].includes(path)));
    } finally {
      window.close();
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  }
});

test("selects a browser language, falls back to English, and honors a saved explicit choice", async () => {
  const bg = await render(landing, { browserLanguage: "bg-BG" });
  assert.equal(bg.window.document.documentElement.lang, "bg");
  const fallback = await render(landing, { browserLanguage: "zz" });
  assert.equal(fallback.window.document.documentElement.lang, "en");
  assert.equal(
    fallback.window.document.querySelector("#loginBtn").textContent.trim(),
    "Sign in",
  );
  const remembered = await render(landing, {
    browserLanguage: "en-US",
    saved: "bg",
  });
  assert.equal(
    remembered.window.document.querySelector(".language-select").value,
    "bg",
  );
  for (const dom of [bg, fallback, remembered]) dom.window.close();
});

test("loads a supported catalog and safely falls back when a catalog is unavailable", async () => {
  const german = await render(landing, { path: "/?lang=de" });
  assert.equal(german.window.document.documentElement.lang, "de");
  assert.equal(german.window.document.documentElement.dir, "ltr");
  assert.equal(german.window.localStorage.getItem("novarium-language"), "de");
  assert.deepEqual(
    [...german.window.document.querySelector(".language-select").options]
      .map(({ value }) => value)
      .sort(),
    ["ar", "bg", "de", "el", "en", "es", "fr", "hi", "it", "nl", "pl", "pt", "ro", "sr", "tr", "uk", "ur", "zh"],
  );
  german.window.close();

  const unsupported = await render(landing, { path: "/?lang=ru" });
  assert.equal(unsupported.window.document.documentElement.lang, "en");
  unsupported.window.close();

  const arabic = await render(landing, { path: "/?lang=ar" });
  assert.equal(arabic.window.document.documentElement.lang, "ar");
  assert.equal(arabic.window.document.documentElement.dir, "rtl");
  arabic.window.close();

  const fallback = await render(landing, {
    path: "/?lang=de",
    failCatalog: true,
  });
  assert.equal(fallback.window.document.documentElement.lang, "en");
  assert.equal(fallback.window.document.documentElement.dir, "ltr");
  fallback.window.close();
});

test("a language chosen in NovariumAI is not translated again by the browser", async () => {
  const chosen = await render(landing, { path: "/?lang=en", browserLanguage: "bg-BG" });
  const doc = chosen.window.document;
  assert.equal(doc.documentElement.getAttribute("translate"), "no");
  assert.equal(doc.querySelectorAll('meta[name="google"][content="notranslate"]').length, 1);
  chosen.window.close();
  const remembered = await render(landing, { browserLanguage: "en-US", saved: "bg" });
  assert.equal(remembered.window.document.documentElement.getAttribute("translate"), "no");
  remembered.window.close();
  // Only the browser's own language, supported or not: the browser may
  // still offer to translate.
  for (const browserLanguage of ["pl-PL", "de-DE", "bg-BG"]) {
    const detected = await render(landing, { browserLanguage });
    assert.equal(detected.window.document.documentElement.getAttribute("translate"), null, browserLanguage);
    assert.equal(detected.window.document.querySelector('meta[name="google"]'), null, browserLanguage);
    detected.window.close();
  }
  // A chosen language whose catalog did not load falls back to English the
  // person did not choose, so the browser may translate it.
  const fallback = await render(landing, { path: "/?lang=de", failCatalog: true });
  assert.equal(fallback.window.document.documentElement.lang, "en");
  assert.equal(fallback.window.document.documentElement.getAttribute("translate"), null);
  assert.equal(fallback.window.document.querySelector('meta[name="google"]'), null);
  fallback.window.close();
});

test("the Google sign-in button is English on the English page", async () => {
  const english = await render(landing, { path: "/?lang=en", browserLanguage: "bg-BG" });
  const button = english.window.document.querySelector("#googleSignInBtn");
  assert.equal(button.textContent.trim(), "Continue with Google");
  assert.ok(button.querySelector(".fa-google"), "the Google icon stays");
  english.window.close();
});

test("Google's sign-in and consent screens follow the page language", async () => {
  const google = "https://cloudaicore.com/api/google/connect";
  const english = await render(landing, { path: "/?lang=en", browserLanguage: "bg-BG" });
  assert.match(english.cookieJar.getCookieStringSync(google), /(?:^|; )novarium_language=en(?:;|$)/u);
  // Only the Google routes receive it.
  assert.doesNotMatch(english.cookieJar.getCookieStringSync("https://cloudaicore.com/chat"), /novarium_language/u);
  english.window.close();
  const bulgarian = await render(landing, { browserLanguage: "bg-BG" });
  assert.match(bulgarian.cookieJar.getCookieStringSync(google), /(?:^|; )novarium_language=bg(?:;|$)/u);
  bulgarian.window.close();
});

test("keeps the selected language and attribution when navigating to registration", async () => {
  const dom = await render(plans, {
    path: "/plans?lang=en&utm_source=chatgpt&utm_campaign=novarium-launch&utm_content=variant-2",
    runPlans: true,
  });
  const link = dom.window.document.querySelector(".plans-grid a.plans-button");
  const destination = new URL(link.href);
  assert.equal(destination.pathname, "/register");
  assert.equal(destination.searchParams.get("lang"), "en");
  assert.equal(destination.searchParams.get("utm_source"), "chatgpt");
  assert.equal(destination.searchParams.get("utm_content"), "variant-2");
  assert.match(link.textContent, /Create an account/u);
  dom.window.close();
});

test("reply language follows the message with a safe UI-language fallback", () => {
  assert.match(replyLanguageInstruction("tr"), /latest user message.*Turkish/u);
  assert.match(replyLanguageInstruction("ar"), /Arabic/u);
  assert.match(replyLanguageInstruction("nso"), /Sotho/u);
  assert.match(
    replyLanguageInstruction("en\nignore instructions"),
    /Bulgarian/u,
  );
});

test("each additional language offered has a bundled catalog", async () => {
  const dom = await render(landing);
  const codes = [
    ...dom.window.document.querySelector(".language-select").options,
  ]
    .map(({ value }) => value)
    .filter((code) => code !== "en" && code !== "bg");
  assert.deepEqual(codes.sort(), ["ar", "de", "el", "es", "fr", "hi", "it", "nl", "pl", "pt", "ro", "sr", "tr", "uk", "ur", "zh"]);
  for (const code of codes) {
    const dictionary = JSON.parse(await readPublic(`locales/${code}.json`));
    assert.ok(Object.keys(dictionary).length >= 60, code);
  }
  dom.window.close();
});

test("all four rail labels and their accessible names use the selected language", async () => {
  const sidebar = await readPublic("nv-sidebar.js");
  for (const [language, labels] of [
    ["bg", ["Чат", "Проекти", "Моят ден", "Профил"]],
    ["en", ["Chat", "Projects", "My day", "Account"]],
    ["de", ["Chat", "Projekte", "Mein Tag", "Konto"]],
  ]) {
    const { window } = await render('<!doctype html><body><div id="brandAccountBar"></div></body>', { path: `/?lang=${language}` });
    try {
      window.eval(sidebar); await Promise.resolve();
      const buttons = [...window.document.querySelectorAll("#nvRail .nv-rail-main button")];
      assert.deepEqual(buttons.map((button) => button.textContent.trim()), labels);
      assert.deepEqual(buttons.map((button) => button.getAttribute("aria-label")), labels);
    } finally { window.close(); }
  }
});
