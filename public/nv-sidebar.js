// Four primary destinations, one responsive bar. Hidden original controls keep
// the existing handlers and routes; the visible chat actions live in one place.
(() => {
  if (globalThis.__nvSidebar) return;
  globalThis.__nvSidebar = true;
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  const FOLDED_KEY = "novariumRailFolded";
  const openSheet = (name, fallback) => {
    if (globalThis.NovariumV2?.openSheet)
      return globalThis.NovariumV2.openSheet(name);
    return fallback?.();
  };
  const event = (name) => document.dispatchEvent(new CustomEvent(name));
  const MAIN = [
    {
      id: "nvRailChat",
      label: "Чат",
      icon: "fa-comments",
      run: () => globalThis.NovariumV2?.showChat?.(),
    },
    {
      id: "nvRailDay",
      label: "Моят ден",
      icon: "fa-sun",
      run: () => openSheet("day", () => event("novarium:daily-plan")),
    },
    {
      id: "nvRailPeople",
      label: "Хора",
      icon: "fa-users",
      run: () => openSheet("people", () => event("novarium:dm")),
    },
    {
      id: "nvRailMore",
      label: "Още",
      icon: "fa-ellipsis",
      run: () => openSheet("more", () => event("novarium:services")),
    },
  ];
  const CHAT_ACTIONS = [
    {
      id: "nvRailNew",
      label: "Нов разговор",
      icon: "fa-pen-to-square",
      run: () => {
        globalThis.NovariumV2?.showChat?.();
        document.getElementById("newChatBtn")?.click();
      },
    },
    {
      id: "nvRailAll",
      label: "История",
      icon: "fa-clock-rotate-left",
      run: () =>
        openSheet("history", () =>
          document.getElementById("mobileMenuBtn")?.click(),
        ),
    },
    {
      id: "nvRailSearch",
      label: "Търсене",
      icon: "fa-magnifying-glass",
      run: () =>
        openSheet("search", () =>
          document.getElementById("searchChatsBtn")?.click(),
        ),
    },
  ];

  function button(item, className = "nv-rail-btn") {
    const node = document.createElement("button");
    node.type = "button";
    node.id = item.id;
    node.className = className;
    node.dataset.nvLabel = item.label;
    node.title = text(item.label);
    node.setAttribute("aria-label", text(item.label));
    if (item.id === "nvRailChat") node.setAttribute("aria-current", "page");
    else if (["nvRailDay", "nvRailPeople", "nvRailMore"].includes(item.id))
      node.setAttribute("aria-haspopup", "dialog");
    const mark = document.createElement("i");
    mark.className = `fa-solid ${item.icon}`;
    mark.setAttribute("aria-hidden", "true");
    const span = document.createElement("span");
    span.textContent = text(item.label);
    node.append(mark, span);
    node.addEventListener("click", async () => {
      if (node.getAttribute("aria-busy") === "true") return;
      node.setAttribute("aria-busy", "true");
      const status = document.getElementById("nvNavigationStatus");
      if (status) status.textContent = "";
      try {
        await item.run();
      } catch {
        if (status)
          status.textContent = text("Разделът не се зареди. Опитай отново.");
      } finally {
        node.removeAttribute("aria-busy");
      }
    });
    return node;
  }

  function setFolded(folded) {
    document.body.classList.toggle("nv-rail-folded", folded);
    const fold = document.getElementById("nvRailFold");
    if (fold) {
      fold.dataset.nvLabel = folded ? "Разгъни менюто" : "Свий менюто";
      const label = text(fold.dataset.nvLabel);
      fold.title = label;
      fold.setAttribute("aria-label", label);
      fold.querySelector("i").className =
        `fa-solid ${folded ? "fa-angles-right" : "fa-angles-left"}`;
    }
    try {
      globalThis.localStorage?.setItem(FOLDED_KEY, folded ? "1" : "0");
    } catch {}
  }

  function addChatActions() {
    const bar = document.getElementById("brandAccountBar");
    if (!bar || document.getElementById("nvChatActions")) return;
    const actions = document.createElement("div");
    actions.id = "nvChatActions";
    actions.className = "nv-chat-actions";
    for (const item of CHAT_ACTIONS)
      actions.append(button(item, "nv-chat-action"));
    const conversationOptions = document.getElementById("chatOptions");
    if (conversationOptions) actions.append(conversationOptions);
    const status = document.createElement("small");
    status.id = "nvNavigationStatus";
    status.setAttribute("role", "status");
    bar.append(actions, status);
  }

  function refreshLabels() {
    for (const control of document.querySelectorAll("#nvRail [data-nv-label], #nvChatActions [data-nv-label]")) {
      const label = text(control.dataset.nvLabel);
      control.title = label;
      control.setAttribute("aria-label", label);
      const span = control.querySelector("span");
      if (span) span.textContent = label;
    }
    document.getElementById("nvRail")?.setAttribute("aria-label", text("Основни раздели"));
  }

  function start() {
    if (document.getElementById("nvRail")) return;
    const rail = document.createElement("nav");
    rail.id = "nvRail";
    rail.className = "nv-rail";
    rail.setAttribute("aria-label", text("Основни раздели"));
    const head = document.createElement("div");
    head.className = "nv-rail-head";
    head.append(
      button(
        {
          id: "nvRailFold",
          label: "Свий менюто",
          icon: "fa-angles-left",
          run: () =>
            setFolded(!document.body.classList.contains("nv-rail-folded")),
        },
        "nv-rail-icon",
      ),
    );
    const main = document.createElement("div");
    main.className = "nv-rail-main";
    for (const item of MAIN) main.append(button(item));
    rail.append(head, main);
    document.body.append(rail);
    document.body.classList.add("nv-rail-on");
    let folded = false;
    try {
      folded = globalThis.localStorage?.getItem(FOLDED_KEY) === "1";
    } catch {}
    setFolded(folded);
    addChatActions();
    // Dynamic controls may be built before the asynchronous locale catalog
    // is ready. Re-render from canonical source labels after it loads.
    globalThis.NovariumLocale?.ready?.then(refreshLabels).catch(() => {});
    // iOS/Android keyboards can resize visualViewport without changing dvh.
    // Hide the tabbar only while a focused chat input is behind the keyboard;
    // restore it as soon as the keyboard/zoom changes or the input blurs.
    const viewport = globalThis.visualViewport;
    if (viewport) {
      const syncKeyboard = () => {
        const keyboard =
          // A send/attachment button can take focus before the keyboard
          // closes. Keep the composer in place until the viewport recovers.
          (document.activeElement?.id === "chatInput" ||
            document.activeElement?.closest?.(".dm-composer")) &&
          viewport.scale === 1 &&
          globalThis.innerHeight - viewport.height > 100 &&
          globalThis.innerWidth <= 900;
        document.body.classList.toggle("nv-keyboard-open", keyboard);
        if (keyboard)
          document.documentElement.style.setProperty(
            "--nv-visual-height",
            `${Math.floor(viewport.height)}px`,
          );
        else
          document.documentElement.style.removeProperty("--nv-visual-height");
      };
      viewport.addEventListener("resize", syncKeyboard);
      document.addEventListener("focusin", syncKeyboard);
      document.addEventListener("focusout", () =>
        globalThis.requestAnimationFrame(syncKeyboard),
      );
      syncKeyboard();
    }
    if (!document.getElementById("nvChatActions")) {
      const watch = new MutationObserver(() => {
        addChatActions();
        if (document.getElementById("nvChatActions")) { refreshLabels(); watch.disconnect(); }
      });
      watch.observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
