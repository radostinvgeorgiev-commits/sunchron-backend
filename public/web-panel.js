(() => {
  const trigger = document.getElementById("webPanelBtn");
  const shell = document.getElementById("appShell");
  const workspace = document.getElementById("workspacePanel");
  if (!trigger || !shell || !workspace) return;

  const tr = (value, args) => globalThis.NovariumLocale?.text?.(value, args) ?? value.replace("{name}", args?.name ?? "");
  const panel = document.createElement("aside");
  panel.id = "nvWebPanel";
  panel.className = "nv-web-panel";
  panel.setAttribute("aria-labelledby", "nvWebTitle");
  panel.hidden = true;
  panel.innerHTML = `
    <header>
      <strong id="nvWebTitle">${tr("Мрежа · браузър")}</strong>
      <button type="button" data-web="new-tab" aria-label="${tr("Нов раздел")}" title="${tr("Нов раздел")}">+</button>
      <button type="button" data-web="home">${tr("Начало")}</button>
      <button type="button" data-web="close" aria-label="${tr("Затвори Мрежа")}">✕</button>
    </header>
    <div class="nv-web-tabs" role="group" aria-label="${tr("Отворени раздели")}" hidden></div>
    <form class="nv-web-address">
      <input name="address" type="text" maxlength="2048" autocapitalize="none" autocomplete="off" spellcheck="false"
        aria-label="${tr("Адрес на сайт")}" placeholder="${tr("Търси или въведи адрес")}">
      <button type="submit">${tr("Отвори")}</button>
      <button type="submit" value="search">${tr("Търси с Google")}</button>
    </form>
    <p class="nv-web-boundary">${tr("Ръчен преглед в този браузър. Аватарът няма свързан виртуален компютър.")}</p>
    <p class="nv-web-note" role="status"></p>
    <section class="nv-web-links" aria-label="${tr("Действия")}">
      <button type="button" data-web="file"><i class="fa-regular fa-file" aria-hidden="true"></i>${tr("Отвори файл")}</button>
      <button type="button" data-web="browser"><i class="fa-solid fa-globe" aria-hidden="true"></i>${tr("Отвори NovariumAI")}</button>
      <a class="nv-web-terminal" data-web-terminal href="https://shell.cloud.google.com/" target="_blank" rel="noopener noreferrer"
        title="${tr("Отваря Google Cloud Shell в нов раздел")}" hidden>
        <i class="fa-solid fa-terminal" aria-hidden="true"></i>${tr("Терминал (външен Google Cloud Shell)")}
        <i class="fa-solid fa-arrow-up-right-from-square nv-web-terminal-out" aria-hidden="true"></i>
      </a>
      <button type="button" data-web="tasks"><i class="fa-solid fa-list-check" aria-hidden="true"></i>${tr("Фонови задачи")}</button>
      <button type="button" data-web="uploads"><i class="fa-regular fa-folder-open" aria-hidden="true"></i>${tr("Качени файлове")}</button>
      <a href="/" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>${tr("Отвори целия сайт")}</a>
    </section>
    <nav class="nv-web-controls" aria-label="${tr("Навигация")}" hidden>
      <button type="button" data-web="back" aria-label="${tr("Предишен въведен адрес")}">←</button>
      <button type="button" data-web="forward" aria-label="${tr("Следващ въведен адрес")}">→</button>
      <button type="button" data-web="reload">${tr("Презареди")}</button>
      <a class="nv-web-external" target="_blank" rel="noopener noreferrer">${tr("Отвори в нов раздел")}</a>
    </nav>
    <div class="nv-web-browser nv-web-view" hidden></div>
    <div class="nv-web-file-view nv-web-view" hidden></div>
    <input class="nv-web-file" type="file" accept=".txt,.md,.csv,.json,.log,.html,.xml,.png,.jpg,.jpeg,.webp,.gif" hidden>
    <section class="nv-web-data" hidden></section>`;
  workspace.append(panel);

  const $ = (selector) => panel.querySelector(selector);
  const byAction = (action) => $(`[data-web="${action}"]`);
  const address = $(".nv-web-address").elements.address;
  const view = $(".nv-web-file-view");
  const browserView = $(".nv-web-browser");
  const tabBar = $(".nv-web-tabs");
  const maxTabs = 8;
  const links = $(".nv-web-links");
  const controls = $(".nv-web-controls");
  const data = $(".nv-web-data");
  const fileInput = $(".nv-web-file");
  let selectedView = "";
  const tabs = [];
  let activeTab;
  let dataRequest;
  let fileReader;
  let generation = 0;
  let panelBinding = null;
  let signedOut = false;
  const BINDING_KEY = "novariumActiveVoiceBinding:v1";
  // Reuse the server-issued identity comparison marker from the current
  // authenticated shell. This marker is not a permission or credential.
  function currentBinding() {
    if (signedOut || shell.hidden) return null;
    const options = globalThis.SynchronChat?.voiceOptions?.();
    const binding = options?.binding;
    if (!options?.authenticated || !/^[a-f0-9]{64}$/u.test(binding || "")) return null;
    try { if (localStorage.getItem(BINDING_KEY) !== binding) return null; }
    catch { /* the private list routes also verify the exact server identity */ }
    return binding;
  }
  function isCurrent(expected = panelBinding, version = generation) {
    return !panel.hidden && !!expected && expected === panelBinding &&
      expected === currentBinding() && version === generation;
  }
  function requireCurrent() {
    if (isCurrent()) return true;
    if (!panel.hidden) close(false);
    return false;
  }

  function status(value) { $(".nv-web-note").textContent = value ? tr(value) : ""; }
  function section(name) {
    generation += 1;
    selectedView = name;
    links.hidden = name !== "home";
    controls.hidden = name !== "browser";
    data.hidden = !["tasks", "uploads"].includes(name);
    view.hidden = name !== "file";
    browserView.hidden = name !== "browser";
    view.replaceChildren();
    dataRequest?.abort();
    dataRequest = null;
    if (fileReader?.readyState === FileReader.LOADING) fileReader.abort();
    fileReader = null;
    status("");
  }

  function renderTabs() {
    tabBar.hidden = tabs.length === 0;
    byAction("new-tab").disabled = tabs.length >= maxTabs;
    for (const tab of tabs) {
      const url = tab.history[tab.pointer];
      const page = url ? new URL(url) : null;
      const label = page?.origin === location.origin ? "NovariumAI" : page?.hostname || tr("Нов раздел");
      tab.button.textContent = label;
      tab.button.title = label;
      tab.button.setAttribute("aria-pressed", String(tab === activeTab));
      tab.close.setAttribute("aria-label", tr("Затвори раздел: {name}", { name: label }));
      if (tab.frame) tab.frame.hidden = tab !== activeTab;
    }
  }

  function showTab(tab, focus = false) {
    activeTab = tab;
    const url = tab?.history[tab.pointer];
    section(url ? "browser" : tab ? "blank" : "home");
    address.value = url || "";
    if (url) {
      $(".nv-web-external").href = url;
      byAction("back").disabled = tab.pointer <= 0;
      byAction("forward").disabled = tab.pointer >= tab.history.length - 1;
      status("Ако сайтът не разрешава преглед тук или изисква вход, отвори го в нов раздел.");
    }
    renderTabs();
    if (focus) {
      if (url) tab.button.focus();
      else address.focus();
    }
  }

  function closeTab(tab) {
    const index = tabs.indexOf(tab);
    if (index < 0) return;
    tabs.splice(index, 1);
    tab.item.remove();
    tab.frame?.remove();
    if (tab === activeTab) showTab(tabs[Math.min(index, tabs.length - 1)], true);
    else {
      renderTabs();
      (activeTab?.button || byAction("new-tab")).focus();
    }
  }

  function newTab(focus = false) {
    if (tabs.length >= maxTabs) {
      status("Затвори раздел, за да отвориш нов. Лимитът е 8.");
      return null;
    }
    const item = document.createElement("div");
    item.className = "nv-web-tab";
    const button = document.createElement("button");
    button.type = "button";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "nv-web-tab-close";
    close.textContent = "×";
    const tab = { item, button, close, history: [], pointer: -1, frame: null };
    button.addEventListener("click", () => showTab(tab, true));
    close.addEventListener("click", () => closeTab(tab));
    item.append(button, close);
    tabs.push(tab);
    tabBar.append(item);
    showTab(tab, focus);
    return tab;
  }

  function navigate(url, addToHistory = true) {
    if (!requireCurrent()) return;
    const tab = activeTab || newTab();
    if (!tab) return;
    if (addToHistory) {
      tab.history = [...tab.history.slice(0, tab.pointer + 1), url];
      tab.pointer = tab.history.length - 1;
    }
    tab.frame?.remove();
    const frame = document.createElement("iframe");
    frame.title = tr("Вътрешен браузър");
    frame.src = `/web-panel.html#${new URLSearchParams({ address: url })}`;
    tab.frame = frame;
    browserView.append(frame);
    showTab(tab);
  }

  function parseAddress(raw) {
    const value = raw.trim();
    if (!value || /[\s\\]/u.test(value)) return;
    try {
      const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
      if (url.protocol !== "https:" || url.username || url.password || url.port ||
          !/\.[a-z]{2,}$/i.test(url.hostname) ||
          /\.(?:localhost|local|internal|test|example|invalid|lan|home|arpa)$/i.test(url.hostname)) return;
      if (url.origin === location.origin && (url.pathname !== "/" || url.search || url.hash)) return;
      return url.href;
    } catch { return undefined; }
  }

  function reset() {
    tabs.length = 0;
    tabBar.replaceChildren();
    browserView.replaceChildren();
    data.replaceChildren();
    fileInput.value = "";
    $(".nv-web-external").removeAttribute("href");
    showTab();
  }

  function open() {
    const binding = currentBinding();
    if (!binding) return false;
    panelBinding = binding;
    if (document.getElementById("sidebar")?.classList.contains("mobile-visible")) {
      document.getElementById("mobileMenuBtn")?.click();
    }
    reset();
    // This is a launcher, not a shell endpoint. Access is verified by Google.
    $("[data-web-terminal]").hidden = document.body.dataset.userRole !== "owner"
      || !/^(?:(?:www\.)?cloudaicore\.com|localhost|127\.0\.0\.1|\[::1\])\.?$/iu.test(location.hostname);
    document.getElementById("dataDrawer").hidden = true;
    document.getElementById("drawerBackdrop").hidden = true;
    workspace.hidden = false;
    document.getElementById("workspaceDashboard").hidden = true;
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    globalThis.NovariumWorkspace?.sync();
    address.focus();
    return true;
  }

  function close(restoreFocus = true) {
    panel.hidden = true;
    panelBinding = null;
    trigger.setAttribute("aria-expanded", "false");
    reset();
    data.replaceChildren();
    globalThis.NovariumWorkspace?.sync();
    if (restoreFocus && !shell.hidden) trigger.focus();
  }

  trigger.addEventListener("click", () => panel.hidden ? open() : close());
  new MutationObserver(() => { if (!panel.hidden && !isCurrent()) close(false); })
    .observe(shell, { attributes: true, attributeFilter: ["hidden", "data-dm-handle"] });
  document.addEventListener("novarium:signed-out", () => {
    signedOut = true;
    if (!panel.hidden) close(false);
  });
  document.addEventListener("novarium:signed-in", () => {
    if (!panel.hidden) close(false);
    signedOut = false;
  });
  globalThis.addEventListener("storage", (event) => {
    if ((event.key === BINDING_KEY || event.key === null) && !panel.hidden && !isCurrent()) close(false);
  });
  globalThis.addEventListener("pagehide", () => { if (!panel.hidden) close(false); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !panel.hidden) requireCurrent(); });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.stopPropagation(); close(); }
  });

  $(".nv-web-address").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!requireCurrent()) return;
    if (event.submitter?.value === "search") {
      const query = address.value.trim();
      if (!query) { status("Въведи дума за търсене."); return; }
      const google = new URL("https://www.google.com/search");
      google.searchParams.set("q", query);
      window.open(google.href, "_blank", "noopener,noreferrer");
      return;
    }
    const url = parseAddress(address.value);
    if (!url) { status("Въведи публичен HTTPS адрес. За вход използвай целия сайт."); return; }
    navigate(url);
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file || !requireCurrent()) return;
    section("file");
    const binding = panelBinding, version = generation;
    if (file.size > 10 * 1024 * 1024) { status("Файлът трябва да е до 10 MB."); return; }
    const title = document.createElement("strong");
    title.textContent = file.name;
    view.append(title);
    status("Само преглед на това устройство. Файлът не се качва.");
    if (/^image\/(?:png|jpeg|webp|gif)$/i.test(file.type)) {
      const image = document.createElement("img");
      image.alt = file.name;
      view.append(image);
      const reader = new FileReader();
      fileReader = reader;
      reader.onload = () => { if (isCurrent(binding, version) && image.isConnected) image.src = reader.result; };
      reader.onerror = () => { if (isCurrent(binding, version) && image.isConnected) status("Файлът не можа да се прочете."); };
      reader.readAsDataURL(file);
    } else if (/\.(?:txt|md|csv|json|log|html?|xml)$/i.test(file.name)) {
      const pre = document.createElement("pre");
      view.append(pre);
      try { const content = await file.text(); if (isCurrent(binding, version) && pre.isConnected) pre.textContent = content; }
      catch { if (isCurrent(binding, version) && pre.isConnected) status("Файлът не можа да се прочете."); }
    } else status("За преглед избери изображение или текстов файл.");
  });

  async function loadData(kind) {
    if (!requireCurrent()) return;
    section(kind);
    const binding = panelBinding, version = generation;
    data.replaceChildren();
    const controller = new AbortController();
    dataRequest = controller;
    status("Зареждане…");
    const heading = document.createElement("h2");
    heading.textContent = tr(kind === "tasks" ? "Фонови задачи" : "Качени файлове");
    const list = document.createElement("ul");
    data.append(heading, list);
    // This is a passive, account-bound listing. The dedicated Library/Files
    // entry owns file management; do not hand off to an unbound dialog here.
    try {
      const response = await fetch(kind === "tasks" ? "/api/task-runs?limit=10" : "/api/knowledge-files",
        { credentials: "same-origin", cache: "no-store", signal: controller.signal,
          headers: { "X-Novarium-Panel-Binding": binding } });
      if (!isCurrent(binding, version)) return;
      if ([401, 403, 409].includes(response.status)) { close(false); return; }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (controller.signal.aborted || selectedView !== kind || !isCurrent(binding, version)) return;
      const rows = kind === "tasks" ? result.items : result.files;
      if (!Array.isArray(rows)) throw new Error();
      status(rows.length ? "" : kind === "tasks" ? "Няма фонови задачи." : "Няма качени файлове.");
      const states = { planning: "Планиране", running: "В ход", partial: "Частично", paused: "На пауза", failed: "Грешка", completed: "Завършена", cancelled: "Спряна" };
      for (const row of rows) {
        const item = document.createElement("li");
        item.textContent = kind === "tasks"
          ? `${row.title || tr("AI задача")} · ${tr(Object.hasOwn(states, row.status) ? states[row.status] : "Неизвестен статус")}`
          : row.name;
        list.append(item);
      }
    } catch {
      if (!controller.signal.aborted && selectedView === kind && isCurrent(binding, version)) status("Не можа да се зареди. Опитай отново.");
    }
  }

  panel.addEventListener("click", (event) => {
    const action = event.target.closest("[data-web]")?.dataset.web;
    if (action === "close") { close(); return; }
    if (!requireCurrent()) { event.preventDefault(); return; }
    if (action === "home") showTab(undefined, true);
    if (action === "new-tab") newTab(true);
    if (action === "browser") navigate(new URL("/", location.origin).href);
    const tab = activeTab;
    if (action === "back" && tab?.pointer > 0) navigate(tab.history[--tab.pointer], false);
    if (action === "forward" && tab && tab.pointer + 1 < tab.history.length) navigate(tab.history[++tab.pointer], false);
    if (action === "reload" && tab?.pointer >= 0) navigate(tab.history[tab.pointer], false);
    if (action === "file") fileInput.click();
    if (action === "tasks" || action === "uploads") void loadData(action);
  });

  // For the v2 shell: open a link from the chat in this panel. Only public
  // HTTPS addresses pass (the same check as the address bar); a new tab is
  // used when one is already showing a page.
  function openUrl(raw) {
    const url = parseAddress(String(raw || ""));
    if (!url || !currentBinding()) return false;
    if (panel.hidden && !open()) return false;
    if (!requireCurrent()) return false;
    if (activeTab && tabs.length < maxTabs) newTab();
    navigate(url);
    return true;
  }
  function openBrowser() {
    if (!currentBinding()) return false;
    if (panel.hidden && !open()) return false;
    if (!requireCurrent()) return false;
    if (!activeTab) newTab(true);
    else showTab(activeTab, true);
    return true;
  }
  globalThis.NovariumWebPanel = Object.freeze({
    openBrowser,
    canOpen: (raw) => Boolean(parseAddress(String(raw || ""))),
    openUrl,
    isOpen: () => !panel.hidden,
  });
})();
