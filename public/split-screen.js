(() => {
  const shell = document.getElementById("appShell");
  const workspace = document.getElementById("workspacePanel");
  const dashboard = document.getElementById("workspaceDashboard");
  const dataDrawer = document.getElementById("dataDrawer");
  const divider = document.getElementById("workspaceDivider");
  const codeWorkspace = document.getElementById("codeWorkspace");
  if (!shell || !workspace || !dashboard || !dataDrawer || !divider) return;

  const WIDTH_KEY = "novariumWorkspaceWidth";
  const MIN_WIDTH = 260;
  const MAX_WIDTH = 760;
  const isMobile = () => matchMedia("(max-width: 653px)").matches;
  const getWidth = () => {
    const value = Number.parseInt(shell.style.getPropertyValue("--nv-workspace-width"), 10);
    return Number.isFinite(value) ? value : MIN_WIDTH;
  };
  const leftWidth = () => shell.classList.contains("nv-left-folded") || innerWidth <= 900 ? 68 : 260;

  function boundedWidth(value) {
    const max = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, innerWidth - leftWidth() - 246));
    return Math.max(MIN_WIDTH, Math.min(max, Math.round(value)));
  }

  function setWidth(value, persist = true) {
    const width = boundedWidth(value);
    shell.style.setProperty("--nv-workspace-width", `${width}px`);
    divider.setAttribute("aria-valuenow", String(width));
    if (persist) {
      try {
        localStorage.setItem(WIDTH_KEY, String(width));
      } catch {
        // The current width still applies for this visit.
      }
    }
  }

  function setMobilePane(pane) {
    const next = pane === "panel" ? "panel" : "chat";
    if (next === "panel" && !workspaceOpen()) dashboardRequested = true;
    shell.dataset.mobilePane = next;
    for (const button of document.querySelectorAll(".mobile-pane-switch [data-mobile-pane]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mobilePane === next));
    }
    sync();
  }

  let dashboardRequested = false;
  function workspaceOpen() {
    return !workspace.hidden;
  }

  const DIALOG_SELECTOR = ".share-dialog:not([hidden]), .community-dialog:not([hidden])";
  // Voice capture is an exclusive modal, not a workspace panel.
  const BODY_DIALOG_SELECTOR = "body > .share-dialog:not(.live-voice-dialog), body > .community-dialog";
  let wasDrawerOpen = false;
  let wasBrowserOpen = false;
  let wasCodeOpen = false;
  let wasDialogOpen = false;

  function closeMountedDialog(dialog) {
    if (!dialog || dialog.hidden) return;
    const closeButton = dialog.querySelector(".share-close");
    if (closeButton) {
      closeButton.click();
      if (!dialog.hidden) dialog.hidden = true;
      return;
    }
    dialog.hidden = true;
  }

  function hideMountedDialogs(except = null) {
    for (const dialog of workspace.querySelectorAll(DIALOG_SELECTOR)) {
      if (dialog !== except) closeMountedDialog(dialog);
    }
  }

  function sync(activateMobile = false) {
    const browser = document.getElementById("nvWebPanel");
    const browserOpen = Boolean(browser && !browser.hidden);
    let activeDialog = workspace.querySelector(DIALOG_SELECTOR);
    const drawerOpen = !dataDrawer.hidden;
    const codeOpen = Boolean(codeWorkspace?.open);
    const dialogOpen = Boolean(activeDialog);
    const moduleOpen = browserOpen || codeOpen || dialogOpen;
    const moduleJustOpened =
      (browserOpen && !wasBrowserOpen) ||
      (codeOpen && !wasCodeOpen) ||
      (dialogOpen && !wasDialogOpen);
    const drawerJustOpened = drawerOpen && !wasDrawerOpen;
    if (drawerOpen && moduleOpen) {
      if (moduleJustOpened && !drawerJustOpened) {
        dataDrawer.hidden = true;
        document.getElementById("drawerBackdrop").hidden = true;
      } else {
        browser?.querySelector('[data-web="close"]')?.click();
        if (codeWorkspace?.open) codeWorkspace.close();
        if (activeDialog) {
          hideMountedDialogs();
          activeDialog = workspace.querySelector(DIALOG_SELECTOR);
        }
      }
    }
    activeDialog = workspace.querySelector(DIALOG_SELECTOR);
    if (codeWorkspace?.open && (browserOpen || activeDialog)) {
      codeWorkspace.close();
    }
    if (activeDialog && (codeWorkspace?.open || browserOpen)) {
      hideMountedDialogs();
      activeDialog = workspace.querySelector(DIALOG_SELECTOR);
    }
    if (activeDialog) hideMountedDialogs(activeDialog);
    activeDialog = workspace.querySelector(DIALOG_SELECTOR);
    const hasModule =
      !dataDrawer.hidden ||
      browserOpen ||
      Boolean(activeDialog) ||
      Boolean(codeWorkspace?.open);
    if (hasModule) dashboardRequested = false;
    const isOpen = dashboardRequested || hasModule;
    workspace.hidden = !isOpen;
    dashboard.hidden = hasModule || !dashboardRequested;
    shell.classList.toggle("workspace-open", isOpen);
    document.body.classList.toggle("workspace-open", isOpen);
    document.getElementById("drawerBackdrop").hidden = true;
    if (isOpen && isMobile() && activateMobile) {
      shell.dataset.mobilePane = "panel";
      for (const button of document.querySelectorAll(".mobile-pane-switch [data-mobile-pane]")) {
        button.setAttribute("aria-pressed", String(button.dataset.mobilePane === "panel"));
      }
    } else if (!isOpen && shell.dataset.mobilePane === "panel") {
      shell.dataset.mobilePane = "chat";
      for (const button of document.querySelectorAll(".mobile-pane-switch [data-mobile-pane]")) {
        button.setAttribute("aria-pressed", String(button.dataset.mobilePane === "chat"));
      }
    }
    wasDrawerOpen = !dataDrawer.hidden;
    wasBrowserOpen = Boolean(browser && !browser.hidden);
    wasCodeOpen = Boolean(codeWorkspace?.open);
    wasDialogOpen = Boolean(workspace.querySelector(DIALOG_SELECTOR));
  }

  function openDashboard() {
    dashboardRequested = true;
    hideMountedDialogs();
    if (codeWorkspace?.open) codeWorkspace.close();
    document.getElementById("nvWebPanel")?.querySelector('[data-web="close"]')?.click();
    dataDrawer.hidden = true;
    sync(true);
    if (isMobile()) setMobilePane("panel");
  }

  function closeWorkspace() {
    dashboardRequested = false;
    hideMountedDialogs();
    if (codeWorkspace?.open) codeWorkspace.close();
    document.getElementById("nvWebPanel")?.querySelector('[data-web="close"]')?.click();
    dataDrawer.hidden = true;
    document.getElementById("drawerBackdrop").hidden = true;
    sync();
    if (isMobile()) setMobilePane("chat");
  }

  function getContext() {
    if (!workspaceOpen()) {
      return { open: false, module: "none", title: "" };
    }
    const cleanTitle = (value) =>
      String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!dataDrawer.hidden) {
      const title = cleanTitle(document.getElementById("dataDrawerTitle")?.textContent);
      return { open: true, module: "drawer", title: title || "Панел" };
    }
    const browser = document.getElementById("nvWebPanel");
    if (browser && !browser.hidden) {
      const heading = cleanTitle(
        browser.querySelector("h2, h3, .nv-web-title")?.textContent || "Браузър",
      );
      return { open: true, module: "browser", title: heading };
    }
    if (codeWorkspace?.open) {
      const heading = cleanTitle(
        codeWorkspace.querySelector("h2, h3, header")?.textContent || "Код",
      );
      return { open: true, module: "code", title: heading };
    }
    const activeDialog = workspace.querySelector(DIALOG_SELECTOR);
    if (activeDialog) {
      const heading = cleanTitle(
        activeDialog.querySelector("h2, h3, .share-title, .community-title")?.textContent ||
          activeDialog.getAttribute("aria-label") ||
          "Модул",
      );
      return { open: true, module: "dialog", title: heading };
    }
    if (!dashboard.hidden) {
      return { open: true, module: "dashboard", title: "Работен панел" };
    }
    return { open: true, module: "panel", title: "Работен панел" };
  }

  globalThis.NovariumWorkspace = Object.freeze({
    open: openDashboard,
    close: closeWorkspace,
    sync,
    setMobilePane,
    getContext,
  });

  for (const button of document.querySelectorAll(".mobile-pane-switch [data-mobile-pane]")) {
    button.addEventListener("click", () => setMobilePane(button.dataset.mobilePane));
  }
  for (const button of document.querySelectorAll("[data-workspace-close]")) {
    button.addEventListener("click", closeWorkspace);
  }
  const sidebar = document.getElementById("sidebar");
  sidebar?.addEventListener("click", (event) => {
    const action = event.target.closest?.("#chatOptions .chat-options-menu button");
    if (action && sidebar.classList.contains("mobile-visible")) {
      document.getElementById("mobileMenuBtn")?.click();
    }
  }, true);
  document.getElementById("sidebarMore")?.addEventListener("click", (event) => {
    const button = event.target.closest?.("button");
    if (!button || button.matches("#assistantPickerBtn, #workModeToolbarBtn")) return;
    if (sidebar?.classList.contains("mobile-visible")) {
      document.getElementById("mobileMenuBtn")?.click();
    }
  }, true);
  for (const button of document.querySelectorAll("#sidebarMore [data-nav-event]")) {
    button.addEventListener("click", () => {
      const eventName = button.dataset.navEvent;
      if (eventName) document.dispatchEvent(new CustomEvent(eventName));
    });
  }
  document.querySelectorAll("#sidebarMore > .sidebar-group > summary").forEach((summary) => {
    summary.addEventListener("click", () => {
      if (shell.classList.contains("nv-left-folded")) {
        document.getElementById("sidebarRailBtn")?.click();
      }
      const current = summary.parentElement;
      for (const group of document.querySelectorAll("#sidebarMore > .sidebar-group")) {
        if (group !== current) group.open = false;
      }
    });
  });

  new MutationObserver(() => sync(true)).observe(dataDrawer, {
    attributes: true,
    attributeFilter: ["hidden"],
  });
  const observeBrowser = () => {
    const browser = document.getElementById("nvWebPanel");
    if (browser && !browser.dataset.workspaceObserved) {
      browser.dataset.workspaceObserved = "true";
      new MutationObserver(() => sync(true)).observe(browser, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
  };
  observeBrowser();
  const observeWorkspaceModules = () => {
    observeBrowser();
    if (codeWorkspace && !codeWorkspace.dataset.workspaceMounted) {
      codeWorkspace.dataset.workspaceMounted = "true";
      codeWorkspace.setAttribute("aria-modal", "false");
      workspace.append(codeWorkspace);
      new MutationObserver(() => sync(true)).observe(codeWorkspace, {
        attributes: true,
        attributeFilter: ["open"],
      });
    }
    let mountedVisible = false;
    for (const dialog of document.querySelectorAll(BODY_DIALOG_SELECTOR)) {
      if (dialog.dataset.workspaceMounted) continue;
      dialog.dataset.workspaceMounted = "true";
      dialog.setAttribute("aria-modal", "false");
      workspace.append(dialog);
      if (!dialog.hidden) mountedVisible = true;
      new MutationObserver(() => sync(true)).observe(dialog, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
    const browser = document.getElementById("nvWebPanel");
    sync(mountedVisible || Boolean(browser && !browser.hidden));
  };
  new MutationObserver(observeWorkspaceModules).observe(document.body, { childList: true });
  observeWorkspaceModules();

  const storedWidth = (() => {
    try {
      return Number.parseInt(localStorage.getItem(WIDTH_KEY), 10);
    } catch {
      return NaN;
    }
  })();
  setWidth(Number.isFinite(storedWidth) ? storedWidth : 420, false);

  let dragging = false;
  divider.addEventListener("pointerdown", (event) => {
    if (isMobile()) return;
    dragging = true;
    divider.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  divider.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    setWidth(shell.getBoundingClientRect().right - event.clientX);
  });
  const endDrag = () => {
    dragging = false;
  };
  divider.addEventListener("pointerup", endDrag);
  divider.addEventListener("pointercancel", endDrag);
  divider.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      setWidth(getWidth() + (event.key === "ArrowLeft" ? 16 : -16));
    } else if (event.key === "Home") {
      event.preventDefault();
      setWidth(MIN_WIDTH);
    } else if (event.key === "End") {
      event.preventDefault();
      setWidth(MAX_WIDTH);
    }
  });
  window.addEventListener("resize", () => {
    if (!isMobile()) setWidth(getWidth(), false);
  });

  document.getElementById("closeDataDrawerBtn")?.addEventListener("click", () => {
    dashboardRequested = false;
  });
  sync();
})();
