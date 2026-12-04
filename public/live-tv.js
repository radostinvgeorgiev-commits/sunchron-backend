(() => {
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  const icon = (name) => `<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
  const PAGE_SIZE = 60;
  const make = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  };
  function create(root) {
    if (!root) return null;
    root.className = "media-tv-catalog";
    root.innerHTML = `
      <header class="tv-heading"><div><span class="tv-eyebrow">NOVARIUM TV</span><h3>${text("Светът на един екран.")}</h3></div><span class="tv-live-tag"><span></span> LIVE</span></header>
      <div class="tv-layout">
        <div class="tv-view">
          <div class="tv-screen" aria-label="${text("Телевизионен екран")}">
            <div class="tv-idle"><div class="tv-orbit">${icon("satellite-dish")}</div><strong>${text("Накъде ще те отведе светът?")}</strong><p>${text("Избери канал и гледай тук.")}</p><span>FREE-TV · WORLDWIDE</span></div>
            <div class="tv-frame-slot"></div>
          </div>
          <div class="tv-now"><div><span class="tv-now-label">${text("СЕГА ГЛЕДАШ")}</span><strong class="tv-now-name">${text("Избери канал")}</strong><span class="tv-now-group"></span></div>
            <div class="tv-controls"><button type="button" class="tv-previous" aria-label="${text("Предишен канал")}" title="${text("Предишен канал")}" disabled>${icon("backward-step")}</button><button type="button" class="tv-next" aria-label="${text("Следващ канал")}" title="${text("Следващ канал")}" disabled>${icon("forward-step")}</button><button type="button" class="tv-stop" aria-label="${text("Спри")}" title="${text("Спри")}" disabled>${icon("stop")}</button><button type="button" class="tv-fullscreen" aria-label="${text("Цял екран")}" title="${text("Цял екран")}" disabled>${icon("expand")}</button></div>
          </div>
          <p class="tv-playback-status" role="status"></p>
          <p class="tv-caption">${text("Канали от Free-TV и IPTV-org. Достъпността зависи от източника и региона.")}</p>
        </div>
        <aside class="tv-guide" aria-label="${text("Телевизионни канали")}">
          <div class="tv-guide-heading"><strong>${text("Канали")}</strong><span class="tv-total">…</span></div>
          <label class="tv-search-label">${icon("magnifying-glass")}<input type="search" class="tv-search" placeholder="${text("Търси канал…")}" aria-label="${text("Търси канал")}" /></label>
          <div class="tv-filter-row"><select class="tv-country" aria-label="${text("Държава или пакет")}"><option value="">${text("Всички държави и пакети")}</option></select><button type="button" class="tv-bulgaria">${text("България")}</button></div>
          <p class="tv-catalog-status" role="status">${text("Зареждане на каналите…")}</p>
          <div class="tv-channel-list" role="group" aria-label="${text("Избери канал")}"></div>
          <button type="button" class="tv-more" hidden>${text("Покажи още")}</button>
          <button type="button" class="tv-reload" hidden>${text("Опитай отново")}</button>
        </aside>
      </div>`;
    const find = (selector) => root.querySelector(selector);
    let channels = [];
    let filtered = [];
    let selected;
    let frame;
    let loading;
    let loaded = false;
    let limit = PAGE_SIZE;
    const countryNames = new Map();
    try {
      const english = new Intl.DisplayNames(["en"], { type: "region" });
      const local = new Intl.DisplayNames([globalThis.NovariumLocale?.language || "bg"], { type: "region" });
      for (let a = 65; a <= 90; a += 1) for (let b = 65; b <= 90; b += 1) {
        const code = String.fromCharCode(a, b);
        const name = english.of(code);
        if (name !== code) countryNames.set(name, local.of(code));
      }
    } catch { /* Source names remain usable in older browsers. */ }
    const groupLabel = (group) => countryNames.get(group) || group;
    const groupsLabel = (channel) => (channel.groups || []).map(groupLabel).join(" · ");
    const usable = (channel) => channel.streams.some((source) => source.kind !== "unavailable");
    function stop() {
      frame?.remove();
      frame = undefined;
      root.classList.remove("is-playing");
      find(".tv-playback-status").textContent = "";
      find(".tv-stop").disabled = true;
      find(".tv-fullscreen").disabled = true;
    }
    function select(channel) {
      stop();
      selected = channel;
      find(".tv-now-name").textContent = channel.name;
      find(".tv-now-group").textContent = groupsLabel(channel);
      find(".tv-previous").disabled = false;
      find(".tv-next").disabled = false;
      for (const button of root.querySelectorAll(".tv-channel")) button.setAttribute("aria-pressed", String(button.dataset.channelId === channel.id));
      if (channel.access === "provider") {
        find(".tv-playback-status").textContent = text("Този канал изисква потвърден достъп от доставчика. Не е включен като свободно излъчване.");
        return;
      }
      if (!usable(channel) && channel.streams.some((source) => source.url.startsWith("http:"))) {
        find(".tv-playback-status").textContent = text("Каталогът предлага само незащитен HTTP адрес за този канал. Браузърът не може да го зареди в защитения сайт.");
        return;
      }
      frame = make("iframe", "tv-player-frame");
      frame.title = channel.name;
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      frame.allowFullscreen = true;
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation");
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      const sourceUrls = channel.streams.filter((s) => s.kind !== "unavailable").map((s) => s.url);
      frame.src = `/tv-player.html#sources=${encodeURIComponent(JSON.stringify(sourceUrls))}`;
      find(".tv-frame-slot").replaceChildren(frame);
      root.classList.add("is-playing");
      find(".tv-playback-status").textContent = text("Свързване с канала…");
      for (const button of root.querySelectorAll(".tv-controls button")) button.disabled = false;
    }
    function render() {
      const searchKey = (value) => value.toLocaleLowerCase().replace(/бнт/gu, "bnt").replace(/тв/gu, "tv").replace(/\s+/gu, "");
      const search = searchKey(find(".tv-search").value.trim());
      const group = find(".tv-country").value;
      filtered = channels.filter((channel) => (!group || channel.groups.includes(group)) &&
        (!search || searchKey(`${channel.name} ${groupsLabel(channel)}`).includes(search)));
      const buttons = filtered.slice(0, limit).map((channel, index) => {
        const button = make("button", "tv-channel");
        button.type = "button";
        button.dataset.channelId = channel.id;
        button.setAttribute("aria-pressed", String(selected?.id === channel.id));
        button.append(make("span", "tv-channel-number", String(index + 1).padStart(3, "0")));
        const details = make("span", "tv-channel-details");
        details.append(make("strong", "", channel.name), make("small", "", groupsLabel(channel)));
        button.append(details);
        const indicator = make("span", `tv-channel-indicator${usable(channel) ? "" : " is-unavailable"}`);
        if (!usable(channel)) {
          const reason = text(channel.access === "provider" ? "Достъп от доставчика" : "Няма съвместим защитен поток");
          indicator.title = reason;
          button.title = reason;
        }
        indicator.setAttribute("aria-hidden", "true");
        button.append(indicator);
        button.addEventListener("click", () => select(channel));
        return button;
      });
      find(".tv-channel-list").replaceChildren(...buttons);
      find(".tv-catalog-status").textContent = `${text("Намерени")}: ${filtered.length} / ${channels.length}`;
      if (!filtered.length) find(".tv-channel-list").append(make("p", "tv-empty", text("Няма канали за това търсене.")));
      find(".tv-more").hidden = limit >= filtered.length;
    }
    async function load() {
      if (loaded) return;
      if (loading) return loading;
      find(".tv-reload").hidden = true;
      find(".tv-catalog-status").textContent = text("Зареждане на каналите…");
      loading = (async () => {
        try {
          const response = await fetch("/data/live-tv-catalog.json?v=20261201-bg", { credentials: "omit", signal: AbortSignal.timeout(15_000) });
          if (!response.ok) throw new Error("CATALOG_HTTP");
          const data = await response.json();
          if (!Array.isArray(data.channels) || !data.channels.length) throw new Error("CATALOG_EMPTY");
          channels = data.channels.filter((c) => typeof c.id === "string" && typeof c.name === "string" && Array.isArray(c.groups) && Array.isArray(c.streams));
          if (!channels.length) throw new Error("CATALOG_EMPTY");
          const options = [...new Set(channels.flatMap((c) => c.groups))].sort((a, b) => groupLabel(a).localeCompare(groupLabel(b)));
          for (const group of options) { const option = make("option", "", groupLabel(group)); option.value = group; find(".tv-country").append(option); }
          find(".tv-total").textContent = String(channels.length);
          loaded = true;
          render();
        } catch {
          find(".tv-catalog-status").textContent = text("Каналите не се заредиха. Опитай отново.");
          find(".tv-reload").hidden = false;
        } finally { loading = undefined; }
      })();
      return loading;
    }
    const reset = () => { limit = PAGE_SIZE; if (loaded) render(); };
    find(".tv-search").addEventListener("input", reset);
    find(".tv-country").addEventListener("change", reset);
    find(".tv-bulgaria").addEventListener("click", () => { find(".tv-country").value = "Bulgaria"; find(".tv-search").value = ""; reset(); });
    find(".tv-more").addEventListener("click", () => { limit += PAGE_SIZE; render(); });
    find(".tv-reload").addEventListener("click", () => void load());
    find(".tv-stop").addEventListener("click", stop);
    const next = (direction) => {
      const list = filtered.filter(usable);
      if (!list.length) return;
      const position = list.indexOf(selected);
      select(list[(position + direction + list.length) % list.length]);
    };
    find(".tv-previous").addEventListener("click", () => next(-1));
    find(".tv-next").addEventListener("click", () => next(1));
    find(".tv-fullscreen").addEventListener("click", () => {
      const request = find(".tv-screen").requestFullscreen?.();
      request?.catch?.(() => { find(".tv-playback-status").textContent = text("Използвай бутона за цял екран в плеъра."); });
    });
    window.addEventListener("message", (event) => {
      if (!frame || event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.type !== "novarium-tv-status") return;
      const states = {
        connecting: "Свързване с канала…", playing: "На живо", blocked: "Натисни Play в плеъра.", embedded: "Излъчването се отваря в плеъра.",
        unavailable: "Каналът не е достъпен в момента или е ограничен за този регион.", unsupported: "За този канал няма съвместим защитен поток. Избери друг канал.",
        denied: "Източникът отказва достъп до канала.", missing: "Адресът на излъчването вече не е наличен при източника.",
        network: "Излъчването не може да се получи от източника.", codec: "Браузърът не поддържа формата на този поток.",
      };
      if (states[event.data.state]) find(".tv-playback-status").textContent = text(states[event.data.state]);
    });
    return { load, stop };
  }
  globalThis.NovariumLiveTV = { create };
})();
