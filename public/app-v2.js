// NovariumAI v2 shell (Фаза 1): a bottom bar with four tabs — Чат, Моят ден,
// Хора, Още — over the existing app, with the clean tokens of app-v2.css.
//
// It is off by default: the classic look stays as it is until v2 passes every
// check. "?ui=v2" turns it on in this browser, "?ui=classic" turns it off
// again (also from "Още"). Without it this file does nothing else.
//
// The tabs only fire the events the app already listens to
// (novarium:daily-plan, novarium:dm …), so sign-in, chat and every module keep
// working as they are. "Още" and anything heavier are loaded only when first
// opened, through NovariumV2.load(name).
(() => {
  const STORAGE_KEY = "novariumUi";
  const VERSION = "20261204-v2";
  const MODULES = Object.freeze({
    day: () => import(`/v2/day.mjs?v=${VERSION}`),
    people: () => import(`/v2/people.mjs?v=${VERSION}`),
    more: () => import(`/v2/more.mjs?v=${VERSION}`),
  });

  function readMode() {
    try {
      return globalThis.localStorage?.getItem(STORAGE_KEY) || "";
    } catch {
      return "";
    }
  }

  function writeMode(value) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, value);
    } catch {
      // Private windows may refuse storage; the URL switch still works once.
    }
  }

  const asked = new URLSearchParams(globalThis.location?.search || "").get(
    "ui",
  );
  if (asked === "v2" || asked === "classic") writeMode(asked);
  if ((asked || readMode()) !== "v2") return;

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
    setClassic() {
      writeMode("classic");
      globalThis.location.replace(globalThis.location.pathname);
    },
  };

  const TABS = [
    { id: "chat", label: "Чат", icon: "fa-comments", run: showChat },
    {
      id: "day",
      label: "Моят ден",
      icon: "fa-sun",
      async run(button) {
        closeMobileMenu();
        button.setAttribute("aria-busy", "true");
        try {
          await load("day").then((m) => m.open());
        } finally {
          button.removeAttribute("aria-busy");
        }
      },
    },
    {
      id: "people",
      label: "Хора",
      icon: "fa-user-group",
      async run(button) {
        closeMobileMenu();
        button.setAttribute("aria-busy", "true");
        try {
          await load("people").then((m) => m.open());
        } finally {
          button.removeAttribute("aria-busy");
        }
      },
    },
    {
      id: "more",
      label: "Още",
      icon: "fa-ellipsis",
      async run(button) {
        button.setAttribute("aria-busy", "true");
        try {
          (await load("more")).open(context);
        } finally {
          button.removeAttribute("aria-busy");
        }
      },
    },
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

  if (doc.body) buildBar();
  else doc.addEventListener("DOMContentLoaded", buildBar, { once: true });

  globalThis.NovariumV2 = Object.freeze({
    load,
    modules: Object.keys(MODULES),
  });
})();
