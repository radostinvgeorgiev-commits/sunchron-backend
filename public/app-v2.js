// NovariumAI unified interface shell: a bottom bar (mobile) / left rail
// (desktop) with four tabs — Чат, Моят ден, Хора, Още — and the clean tokens
// of app-v2.css. Always active as the single site version (no legacy classic
// switch).
//
// "Моят ден", "Хора" and "Още" are sheets (public/v2/*.mjs) loaded only when
// their tab is first pressed, through NovariumV2.load(name). On a computer they
// open in the right work area instead, beside the chat (public/v2/workspace.mjs
// sets up that three-column layout); "Хора" in turn
// loads public/modules/{messages,calls,feed,channels}.js per section.
(() => {
  const VERSION = "20261208-fullwidth";
  const MODULES = Object.freeze({
    day: () => import(`/v2/day.mjs?v=${VERSION}`),
    people: () => import(`/v2/people.mjs?v=${VERSION}`),
    more: () => import(`/v2/more.mjs?v=${VERSION}`),
    specialists: () => import(`/v2/specialists.mjs?v=${VERSION}`),
    history: () => import(`/v2/history.mjs?v=${VERSION}`),
    search: () => import(`/v2/search.mjs?v=${VERSION}`),
    trust: () => import(`/v2/trust.mjs?v=${VERSION}`),
    workspace: () => import(`/v2/workspace.mjs?v=${VERSION}`),
  });

  const doc = globalThis.document;
  const root = doc.documentElement;
  root.dataset.ui = "v2";

  if (!doc.querySelector('link[href^="/app-v2.css"]')) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `/app-v2.css?v=${VERSION}`;
    doc.head.append(link);
  }

  const loaded = new Map();
  function load(name) {
    const importer = MODULES[name];
    if (!importer)
      return Promise.reject(new Error(`Unknown v2 module: ${name}`));
    if (!loaded.has(name)) {
      const pending = importer().catch((error) => {
        loaded.delete(name); // a failed load may be tried again
        throw error;
      });
      loaded.set(name, pending);
    }
    return loaded.get(name);
  }

  const dispatch = (name) => doc.dispatchEvent(new CustomEvent(name));

  function closeMobileMenu() {
    const sidebar = doc.getElementById("sidebar");
    if (sidebar?.classList.contains("mobile-visible")) {
      doc.getElementById("mobileMenuBtn")?.click();
    }
  }

  function showChat() {
    closeMobileMenu();
    const chatPane = doc.querySelector(
      '.mobile-pane-switch [data-mobile-pane="chat"]',
    );
    if (chatPane && chatPane.offsetParent !== null) chatPane.click();
    for (const dialog of doc.querySelectorAll("dialog[open]")) dialog.close?.();
    doc.getElementById("chatInput")?.focus({ preventScroll: true });
  }

  const context = {
    dispatch,
    closeMobileMenu,
    showChat,
    openSheet: (name) => load(name).then((module) => module.open(context)),
  };

  // A sheet module loads on the first press of its tab and is reused after.
  const openSheet = (name) => async (button) => {
    closeMobileMenu();
    button.setAttribute("aria-busy", "true");
    try {
      await context.openSheet(name);
    } finally {
      button.removeAttribute("aria-busy");
    }
  };

  // The agent may ask to open a link or a section on the right; the person
  // answers "Отвори" or "Не сега" (public/v2/workspace.mjs).
  const propose = (request) =>
    load("workspace").then((module) => module.propose(request, context));

  const TABS = [
    { id: "chat", label: "Чат", icon: "fa-comments", run: showChat },
    { id: "day", label: "Моят ден", icon: "fa-sun", run: openSheet("day") },
    {
      id: "people",
      label: "Хора",
      icon: "fa-user-group",
      run: openSheet("people"),
    },
    { id: "more", label: "Още", icon: "fa-ellipsis", run: openSheet("more") },
  ];

  function buildBar() {
    const nav = doc.createElement("nav");
    nav.className = "v2-tabbar";
    nav.setAttribute("aria-label", "Основни раздели");
    for (const tab of TABS) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "v2-tab";
      button.dataset.v2Tab = tab.id;
      const icon = doc.createElement("i");
      icon.className = `fa-solid ${tab.icon}`;
      icon.setAttribute("aria-hidden", "true");
      const label = doc.createElement("span");
      label.textContent = tab.label;
      button.append(icon, label);
      button.addEventListener("click", async () => {
        for (const other of nav.querySelectorAll(".v2-tab")) {
          if (other === button) other.setAttribute("aria-current", "page");
          else other.removeAttribute("aria-current");
        }
        try {
          await tab.run(button);
        } catch (error) {
          console.error("[v2]", tab.id, error);
        }
      });
      nav.append(button);
    }
    nav
      .querySelector('[data-v2-tab="chat"]')
      .setAttribute("aria-current", "page");
    doc.body.append(nav);
  }

  function start() {
    load("workspace")
      .then((module) => module.setup(context))
      .catch((error) => console.error("[v2] workspace", error));
  }

  if (doc.body) start();
  else doc.addEventListener("DOMContentLoaded", start, { once: true });

  globalThis.NovariumV2 = Object.freeze({
    load,
    openSheet: (name) => context.openSheet(name),
    propose,
    modules: Object.keys(MODULES),
  });
})();
