// The left bar, as on the big AI sites (РАДКО, 14.12.2026: „5 бутона основни:
// ново, търсене, проекти, библиотека, плъгини … долу както си е другите“).
// It only opens what the page already has; the row under the message box
// stays as it is. On a computer the bar stands on the left; on a phone it
// slides in from the ☰ button next to the NovariumAI logo.
(() => {
  if (globalThis.__nvSidebar) return;
  globalThis.__nvSidebar = true;
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  const RECENT = 12;
  const FOLDED_KEY = "novariumRailFolded";

  // novariumai.com is the clean site for customers: the owner's projects
  // live on the work center, cloudaicore.com (app.js, v2/more.mjs).
  const customerSite = () => /^(?:www\.)?novariumai\.com\.?$/iu.test(String(globalThis.location?.hostname || ""));
  const openSheet = (name, fallback) => {
    if (globalThis.NovariumV2?.openSheet) return globalThis.NovariumV2.openSheet(name);
    return fallback?.();
  };
  const event = (name) => document.dispatchEvent(new CustomEvent(name));

  const MAIN = [
    { id: "nvRailNew", label: "Нов разговор", icon: "fa-pen-to-square", run: () => document.getElementById("newChatBtn")?.click() },
    { id: "nvRailSearch", label: "Търсене", icon: "fa-magnifying-glass", run: () => openSheet("search", () => document.getElementById("searchChatsBtn")?.click()) },
    {
      id: "nvRailProjects",
      label: "Проекти",
      icon: "fa-folder-tree",
      run: () => document.getElementById("projectsMenuBtn")?.click(),
      shown: () => document.body.dataset.userRole === "owner" && !customerSite(),
    },
    { id: "nvRailLibrary", label: "Библиотека", icon: "fa-book", run: () => event("novarium:knowledge-files") },
    // RADKO 15.12: „Връзки“ is one of the main buttons (Google, Gmail, Drive,
    // Calendar, GitHub with Свържи/Разкачи), and „Плъгини“ are named for what
    // they are: the specialists who answer.
    { id: "nvRailConnections", label: "Връзки", icon: "fa-plug", run: () => document.getElementById("toolsBtn")?.click() },
    { id: "nvRailPlugins", label: "Специалисти", icon: "fa-user-tie", run: () => openSheet("specialists", () => event("novarium:pick-assistant")) },
  ];

  const button = (id, label, icon, onClick, className = "nv-rail-btn") => {
    const item = document.createElement("button");
    item.type = "button";
    if (id) item.id = id;
    item.className = className;
    item.title = text(label);
    const mark = document.createElement("i");
    mark.className = `fa-solid ${icon}`;
    mark.setAttribute("aria-hidden", "true");
    const span = document.createElement("span");
    span.textContent = text(label);
    item.append(mark, span);
    item.addEventListener("click", onClick);
    return item;
  };

  function build() {
    const rail = document.createElement("nav");
    rail.id = "nvRail";
    rail.className = "nv-rail";
    rail.setAttribute("aria-label", text("Главно меню"));

    const head = document.createElement("div");
    head.className = "nv-rail-head";
    const fold = button("nvRailFold", "Свий менюто", "fa-angles-left", () => setFolded(!document.body.classList.contains("nv-rail-folded")), "nv-rail-icon");
    head.append(fold);

    const main = document.createElement("div");
    main.className = "nv-rail-main";
    for (const item of MAIN) {
      const node = button(item.id, item.label, item.icon, () => {
        closeDrawer();
        item.run();
      });
      if (item.shown) node.dataset.nvShown = "check";
      main.append(node);
    }

    const recentTitle = document.createElement("p");
    recentTitle.className = "nv-rail-title";
    recentTitle.textContent = text("Скорошни");
    const recent = document.createElement("div");
    recent.id = "nvRailRecent";
    recent.className = "nv-rail-recent";
    const all = button("nvRailAll", "Всички разговори", "fa-clock-rotate-left", () => {
      closeDrawer();
      openSheet("history", () => document.getElementById("mobileMenuBtn")?.click());
    }, "nv-rail-btn nv-rail-all");

    rail.append(head, main, recentTitle, recent, all);
    return rail;
  }

  // Projects only for the owner, and not on the customers' site.
  function refreshShown(rail) {
    for (const item of MAIN) {
      if (!item.shown) continue;
      const node = rail.querySelector(`#${item.id}`);
      if (node) node.hidden = !item.shown();
    }
  }

  // The newest conversations, mirrored from the list app.js keeps (the
  // „История“ sheet moves that list, so the bar shows copies that press the
  // originals).
  function mirrorRecent(rail) {
    const target = rail.querySelector("#nvRailRecent");
    const list = document.getElementById("conversationList");
    if (!target || !list) return;
    const items = [...list.querySelectorAll("button[data-session-id]")].slice(0, RECENT);
    rail.querySelector(".nv-rail-title").hidden = !items.length;
    target.replaceChildren(
      ...items.map((original) => {
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "nv-rail-chat";
        copy.dataset.sessionId = original.dataset.sessionId;
        if (original.classList.contains("active")) copy.classList.add("active");
        copy.textContent = original.textContent;
        copy.title = original.textContent;
        copy.addEventListener("click", () => {
          closeDrawer();
          original.click();
        });
        return copy;
      }),
    );
  }

  function setFolded(folded) {
    document.body.classList.toggle("nv-rail-folded", folded);
    const fold = document.getElementById("nvRailFold");
    if (fold) {
      const label = text(folded ? "Разгъни менюто" : "Свий менюто");
      fold.title = label;
      fold.setAttribute("aria-label", label);
      fold.querySelector("i").className = `fa-solid ${folded ? "fa-angles-right" : "fa-angles-left"}`;
    }
    try {
      globalThis.localStorage?.setItem(FOLDED_KEY, folded ? "1" : "0");
    } catch {
      // A private window keeps no setting; the bar still folds.
    }
  }

  function openDrawer() {
    document.body.classList.add("nv-rail-open");
    document.getElementById("nvRailMenuBtn")?.setAttribute("aria-expanded", "true");
  }
  function closeDrawer() {
    document.body.classList.remove("nv-rail-open");
    document.getElementById("nvRailMenuBtn")?.setAttribute("aria-expanded", "false");
  }

  function addMenuButton() {
    if (document.getElementById("nvRailMenuBtn")) return;
    const bar = document.getElementById("brandAccountBar");
    if (!bar) return;
    const menu = button("nvRailMenuBtn", "Меню", "fa-bars", (clickEvent) => {
      clickEvent.stopPropagation();
      if (document.body.classList.contains("nv-rail-open")) closeDrawer();
      else openDrawer();
    }, "nv-rail-menu");
    menu.setAttribute("aria-controls", "nvRail");
    menu.setAttribute("aria-expanded", "false");
    bar.prepend(menu);
  }

  function start() {
    if (document.getElementById("nvRail")) return;
    const rail = build();
    const backdrop = document.createElement("div");
    backdrop.id = "nvRailBackdrop";
    backdrop.className = "nv-rail-backdrop";
    backdrop.addEventListener("click", closeDrawer);
    document.body.append(rail, backdrop);
    document.body.classList.add("nv-rail-on");
    let folded = false;
    try {
      folded = globalThis.localStorage?.getItem(FOLDED_KEY) === "1";
    } catch {
      folded = false;
    }
    setFolded(folded);
    refreshShown(rail);
    mirrorRecent(rail);
    addMenuButton();
    document.addEventListener("keydown", (keyEvent) => {
      if (keyEvent.key === "Escape") closeDrawer();
    });
    new MutationObserver(() => refreshShown(rail)).observe(document.body, { attributes: true, attributeFilter: ["data-user-role"] });
    const list = document.getElementById("conversationList");
    if (list) new MutationObserver(() => mirrorRecent(rail)).observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    // The logo bar is made by ui-refresh.js; it may come a moment later.
    if (!document.getElementById("nvRailMenuBtn")) {
      const watch = new MutationObserver(() => {
        addMenuButton();
        if (document.getElementById("nvRailMenuBtn")) watch.disconnect();
      });
      watch.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
