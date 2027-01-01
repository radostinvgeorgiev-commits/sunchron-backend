// NovariumAI unified interface shell: a bottom bar (mobile) / left rail
// (desktop) with four avatar tabs — Чат, Проекти, Моят ден, Профил — and the clean tokens
// of app-v2.css. Always active as the single site version (no legacy classic
// switch).
//
// Personal destinations and the separate community entry are sheets (public/v2/*.mjs) loaded only when
// their tab is first pressed, through NovariumV2.load(name). On a computer they
// open in the right work area instead, beside the chat (public/v2/workspace.mjs
// sets up that three-column layout); "Хора" in turn
// loads public/modules/{messages,calls,feed,channels}.js per section.
(() => {
  const VERSION = "20270101-avatar-navigation-r2";
  const MODULES = Object.freeze({
    day: () => import(`/v2/day.mjs?v=${VERSION}`),
    projects: () => import(`/v2/day.mjs?v=${VERSION}`).then((module) => ({ open: module.openProjects })),
    connections: () => import(`/v2/more.mjs?v=${VERSION}`).then((module) => ({ open: module.openConnectedApps })),
    people: () => import(`/v2/people.mjs?v=${VERSION}`),
    more: () => import(`/v2/more.mjs?v=${VERSION}`),
    ownerTools: () => import(`/v2/more.mjs?v=${VERSION}`).then((module) => ({ open: module.openOwnerTools })),
    avatar: () => import(`/v2/more.mjs?v=${VERSION}`).then((module) => ({ open: module.openAvatar })),
    memory: () => import(`/v2/more.mjs?v=${VERSION}`).then((module) => ({ open: module.openMemory })),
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
    for (const dialog of doc.querySelectorAll("dialog[open], .v2-panel:not([hidden])")) dialog.close?.();
    doc.getElementById("chatInput")?.focus({ preventScroll: true });
  }

  const context = {
    dispatch,
    closeMobileMenu,
    showChat,
    openSheet: (name, ...args) => load(name).then((module) => module.open(context, ...args)),
  };

  // The agent may propose a section, but user opens it explicitly.
  const propose = (request) => load("workspace").then((module) => module.propose(request, context));

  function start() {
    load("workspace")
      .then((module) => module.setup(context))
      .catch((error) => console.error("[v2] workspace", error));
  }

  if (doc.body) start();
  else doc.addEventListener("DOMContentLoaded", start, { once: true });

  globalThis.NovariumV2 = Object.freeze({
    load,
    openSheet: (name, ...args) => context.openSheet(name, ...args),
    showChat,
    propose,
    modules: Object.keys(MODULES),
  });
})();
