(() => {
  // Full-screen "Общност & Чат" app:
  // Tab 1: Социална мрежа (feed, topic filters, likes, comments, moderation)
  // Tab 2: Чат с хора (real Messenger-style chat with people directory — NO email typing —
  //        bubbles, images/files, emoji reactions, and auto-refresh).
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "community-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", text("Социална мрежа и чат с хора"));
  const icon = (name) => `<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
  const tabs = [
    ["feed", "Мрежа", "users"],
    ["chat", "Чат", "comments"],
    ["media", "Медия", "circle-play"],
    ["market", "Пазар", "cart-shopping"],
    ["services", "Услуги", "screwdriver-wrench"],
  ];
  dialog.innerHTML = `
    <div class="community-shell">
      <header class="community-topbar">
        <div class="community-brand"><img src="/novariumai-mark.png" alt="" width="32" height="32" /><strong>NovariumAI</strong></div>
        <nav class="community-nav" aria-label="${text("Общност")}">
          ${tabs.map(([id, label, symbol]) => `
            <button type="button" class="community-tab" data-tab="${id}" aria-pressed="${id === "feed"}">
              ${icon(symbol)} <span>${text(label)}</span>
            </button>`).join("")}
        </nav>
        <button type="button" class="share-close community-icon" aria-label="${text("Затвори")}" title="${text("Затвори")}">${icon("xmark")}</button>
      </header>

      <section class="community-pane" data-pane="feed">
        <div class="community-feed-layout">
          <aside class="community-topics" aria-labelledby="communityTopicsTitle">
            <h2 id="communityTopicsTitle">${text("Теми")}</h2>
            <div class="community-filters"></div>
          </aside>
          <div class="community-feed-main">
            <header class="community-feed-heading"><h1>${text("Общност")}</h1></header>
            <form class="community-form">
              <label for="communityPostBody" class="community-form-title">${text("Нова публикация")}</label>
              <textarea id="communityPostBody" name="body" rows="3" maxlength="1200" placeholder="${text("Какво искаш да споделиш?")}"></textarea>
              <div class="community-form-actions">
                <select name="category" aria-label="${text("Тема")}"></select>
                <label class="community-attachment">
                  ${icon("image")} <span>${text("Снимка / Файл")}</span>
                  <input name="file" type="file" accept="image/*,application/pdf,text/plain,text/csv" />
                </label>
                <button type="submit" class="community-primary">${text("Публикувай")}</button>
              </div>
              <small class="community-file-name"></small>
            </form>
            <p class="share-status community-status" role="status"></p>
            <ul class="community-list"></ul>
          </div>
        </div>
      </section>

      <section class="community-pane" data-pane="media" hidden style="flex:1 1 auto;overflow-y:auto;padding:14px;max-width:760px;width:100%;margin:0 auto;">
        <p style="margin:0 0 10px;opacity:0.85;font-size:0.88rem;">📺 ${text("Novarium Стрийминг — качвай собствени видеа от телефона, излъчвай на живо или споделяй YouTube.")}</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <label class="primary" style="display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:999px;cursor:pointer;font-weight:700;font-size:0.86rem;">
            🎥 ${text("Качи видео от телефона")}
            <input type="file" class="media-upload-input" accept="video/mp4,video/webm,video/quicktime" hidden />
          </label>
          <button type="button" class="media-go-live-btn" style="padding:9px 14px;border-radius:999px;border:1px solid #ef4444;background:#b91c1c;color:#fff;font-weight:700;font-size:0.86rem;cursor:pointer;">🔴 ${text("Излъчвай на живо")}</button>
        </div>
        <section class="media-live" aria-labelledby="mediaLiveTitle">
          <div class="media-live-header">
            <h2 id="mediaLiveTitle">${text("Novarium ТВ и радио")}</h2>
            <p>${text("Безплатни официални излъчвания. Източникът и наличността зависят от оператора.")}</p>
          </div>
          <div class="media-live-nav" role="group" aria-label="${text("Вид програма")}">
            <button type="button" data-live-kind="tv" aria-pressed="true">${icon("tv")} ${text("Телевизия")}</button>
            <button type="button" data-live-kind="radio" aria-pressed="false">${icon("radio")} ${text("Радио")}</button>
          </div>
          <div class="media-live-stations" role="group" aria-label="${text("Избери канал или станция")}"></div>
          <div class="media-live-now" hidden>
            <div class="media-live-now-controls">
              <strong class="media-live-name"></strong>
              <button type="button" class="media-live-stop">${text("Спри")}</button>
            </div>
            <div class="media-live-player"></div>
            <p class="media-live-status" role="status"></p>
            <a class="media-live-source" target="_blank" rel="noopener">${text("Отвори официалния източник ↗")}</a>
          </div>
          <details class="media-live-directory">
            <summary>${text("Още официални канали и радиа в нов раздел")}</summary>
            <div class="media-live-links"></div>
          </details>
        </section>
        <details style="margin-bottom:10px;padding:10px;border-radius:12px;border:1px solid rgba(123,92,255,0.3);background:rgba(17,18,58,0.75);">
          <summary style="cursor:pointer;font-size:0.86rem;font-weight:700;">+ ${text("Или добави YouTube / Shorts линк")}</summary>
          <form class="media-form" style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <input name="videoUrl" type="url" placeholder="${text("Постави YouTube или Shorts линк…")}" required />
            <input name="title" type="text" maxlength="120" placeholder="${text("Заглавие (по желание)")}" />
            <button type="submit" class="primary">📺 ${text("Публикувай линк")}</button>
          </form>
        </details>
        <p class="media-status" role="status" style="min-height:1.2em;font-size:0.88rem;color:#00f0ff;"></p>
        <div class="media-list" style="display:flex;flex-direction:column;gap:14px;"></div>
      </section>

      <section class="community-pane" data-pane="market" hidden style="flex:1 1 auto;overflow-y:auto;padding:14px;max-width:860px;width:100%;margin:0 auto;">
        <p style="margin:0 0 10px;opacity:0.85;font-size:0.88rem;">🛒 ${text("Novarium Пазар — нашият собствен е-магазин. Публикувай продукт със снимка и цена и се свързвай директно в чата.")}</p>
        <details style="margin-bottom:10px;padding:10px;border-radius:12px;border:1px solid rgba(0,240,255,0.35);background:rgba(17,18,58,0.85);">
          <summary style="cursor:pointer;font-weight:700;font-size:0.9rem;">+ ${text("Добави продукт / услуга в магазина")}</summary>
          <form class="market-form" style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <input name="title" type="text" maxlength="120" placeholder="${text("Име на продукта или услугата")}" required />
            <div style="display:flex;gap:6px;">
              <input name="price" type="number" step="0.01" min="0" placeholder="${text("Цена")}" required style="flex:1;" />
              <select name="currency" class="avatar-role-select" style="width:90px;">
                <option value="EUR">EUR</option>
                <option value="BGN">BGN</option>
                <option value="USD">USD</option>
              </select>
              <select name="category" class="avatar-role-select" style="flex:1;"></select>
            </div>
            <textarea name="description" rows="2" maxlength="1000" placeholder="${text("Описание (състояние, доставка, детайли…)")}"></textarea>
            <label style="padding:8px 12px;border-radius:999px;border:1px solid rgba(0,240,255,0.4);background:rgba(123,92,255,0.2);cursor:pointer;font-size:0.85rem;text-align:center;">
              📸 ${text("Снимка от галерията")}
              <input name="file" type="file" accept="image/*" hidden />
            </label>
            <button type="submit" class="primary">🛒 ${text("Публикувай в Пазара")}</button>
          </form>
        </details>
        <input type="search" class="market-search" placeholder="🔍 ${text("Търси продукт в Novarium Пазар…")}" style="width:100%;padding:9px 12px;border-radius:12px;border:1px solid rgba(123,92,255,0.4);background:#11123a;color:#fff;margin-bottom:8px;" />
        <p class="market-status" role="status" style="min-height:1.2em;font-size:0.88rem;color:#00f0ff;"></p>
        <div class="market-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;"></div>
      </section>

      <section class="community-pane" data-pane="services" hidden style="flex:1 1 auto;overflow-y:auto;padding:14px;max-width:860px;width:100%;margin:0 auto;">
        <p style="margin:0 0 10px;opacity:0.85;font-size:0.88rem;">🛠️ ${text("Център за услуги — майстори, ремонти, уроци, дизайн, транспорт, консултации. Свържи се директно с 1 клик.")}</p>
        <details style="margin-bottom:10px;padding:10px;border-radius:12px;border:1px solid rgba(0,240,255,0.35);background:rgba(17,18,58,0.85);">
          <summary style="cursor:pointer;font-weight:700;font-size:0.9rem;">+ ${text("Предложи услуга")}</summary>
          <form class="services-form" style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <input name="title" type="text" maxlength="120" placeholder="${text("Каква услуга предлагаш? (напр. Ел. услуги / Уроци / Ремонт)")}" required />
            <div style="display:flex;gap:6px;">
              <input name="city" type="text" maxlength="60" placeholder="${text("Град или Онлайн")}" style="flex:1;" />
              <input name="price" type="number" step="0.01" min="0" placeholder="${text("Цена")}" required style="width:95px;" />
              <select name="currency" class="avatar-role-select" style="width:82px;">
                <option value="EUR">EUR</option>
                <option value="BGN">BGN</option>
                <option value="USD">USD</option>
              </select>
            </div>
            <textarea name="description" rows="2" maxlength="1000" placeholder="${text("Опиши опита си, работно време и какво включва услугата…")}"></textarea>
            <label style="padding:8px 12px;border-radius:999px;border:1px solid rgba(0,240,255,0.4);background:rgba(123,92,255,0.2);cursor:pointer;font-size:0.85rem;text-align:center;">
              📸 ${text("Снимка от галерията (по желание)")}
              <input name="file" type="file" accept="image/*" hidden />
            </label>
            <button type="submit" class="primary">🛠️ ${text("Публикувай услуга")}</button>
          </form>
        </details>
        <input type="search" class="services-search" placeholder="🔍 ${text("Търси услуга или град…")}" style="width:100%;padding:9px 12px;border-radius:12px;border:1px solid rgba(123,92,255,0.4);background:#11123a;color:#fff;margin-bottom:8px;" />
        <p class="services-status" role="status" style="min-height:1.2em;font-size:0.88rem;color:#00f0ff;"></p>
        <div class="services-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;"></div>
      </section>

      <section class="community-pane" data-pane="chat" hidden>
        <aside class="dm-list-view" aria-labelledby="dmTitle">
          <header class="dm-sidebar-head">
            <h1 id="dmTitle">${text("Съобщения")}</h1>
            <button type="button" class="dm-refresh-btn community-icon" aria-label="${text("Обнови")}" title="${text("Обнови")}">${icon("rotate-right")}</button>
          </header>
          <label class="dm-search-field">${icon("magnifying-glass")}
            <input type="search" class="dm-search" aria-label="${text("Търси разговор или човек")}" placeholder="${text("Търси разговор или човек")}" />
          </label>
          <p class="dm-directory-status community-status" role="status"></p>
          <section aria-labelledby="dmThreadsTitle">
            <h2 id="dmThreadsTitle">${text("Разговори")}</h2>
            <div class="dm-threads"></div>
          </section>
          <section aria-labelledby="dmPeopleTitle">
            <h2 id="dmPeopleTitle">${text("Хора в NovariumAI")}</h2>
            <div class="dm-people"></div>
          </section>
        </aside>

        <div class="dm-placeholder">
          <span class="community-avatar" aria-hidden="true">${icon("comments")}</span>
          <h2>${text("Избери разговор")}</h2>
          <p>${text("Отвори разговор или избери човек, на когото да пишеш.")}</p>
        </div>

        <div class="dm-room-view" hidden>
          <header class="dm-room-head">
            <button type="button" class="dm-back-btn community-icon" aria-label="${text("Назад към разговорите")}" title="${text("Назад към разговорите")}">${icon("arrow-left")}</button>
            <span class="dm-peer-avatar community-avatar" aria-hidden="true"></span>
            <h2 class="dm-peer-name" tabindex="-1"></h2>
            <button type="button" class="dm-voice-call-btn community-call-action" title="${text("Гласово обаждане")}" aria-label="${text("Гласово обаждане")}">${icon("phone")} <span>${text("Позвъни")}</span></button>
            <button type="button" class="dm-video-call-btn community-call-action" title="${text("Видео разговор")}" aria-label="${text("Видео разговор")}">${icon("video")} <span>${text("Видео")}</span></button>
          </header>
          <div class="dm-messages" role="region" aria-label="${text("История на съобщенията")}" tabindex="0"></div>
          <p class="dm-status community-status" role="status"></p>
          <form class="dm-composer">
            <div class="dm-composer-row">
              <label class="community-attachment community-icon" title="${text("Прикачи снимка или файл")}">
                ${icon("paperclip")}
                <input name="file" type="file" aria-label="${text("Прикачи снимка или файл")}" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,text/csv" />
              </label>
              <button type="button" class="dm-mic-btn community-icon" aria-pressed="false" title="${text("Гласово съобщение с превод")}" aria-label="${text("Гласово съобщение с превод")}">${icon("microphone")}</button>
              <input name="body" type="text" maxlength="1000" aria-label="${text("Напиши съобщение…")}" placeholder="${text("Напиши съобщение…")}" />
              <button type="submit" class="community-primary community-icon dm-send" title="${text("Изпрати")}" aria-label="${text("Изпрати")}">${icon("paper-plane")}</button>
            </div>
            <div class="dm-attachment-preview" hidden>
              <span class="dm-file-name"></span>
              <button type="button" class="dm-remove-file community-icon" title="${text("Премахни файла")}" aria-label="${text("Премахни файла")}">${icon("xmark")}</button>
            </div>
          </form>
        </div>

        <div class="dm-call-overlay" hidden aria-labelledby="dmCallTitle">
          <header class="dm-call-toolbar">
            <strong id="dmCallTitle" class="dm-call-title"></strong>
            <div class="dm-call-controls">
              <button type="button" class="dm-call-mute-btn community-call-action" aria-pressed="false" title="${text("Заглуши микрофона")}">
                ${icon("microphone-slash")} <span>${text("Заглуши")}</span>
              </button>
              <button type="button" class="dm-call-mic-btn community-call-action" aria-pressed="false">
                ${icon("closed-captioning")} <span>${text("Превеждай")}</span>
              </button>
              <button type="button" class="dm-call-tts-btn community-call-action" aria-pressed="false">
                ${icon("volume-high")} <span>${text("Озвучи")}</span>
              </button>
              <button type="button" class="dm-call-close-btn community-call-action">
                ${icon("phone-slash")} <span>${text("Край")}</span>
              </button>
            </div>
          </header>
          <div class="dm-call-stage">
            <video class="dm-remote-video" autoplay playsinline></video>
            <div class="dm-call-state">
              <span class="dm-call-avatar community-avatar" aria-hidden="true"></span>
              <p class="dm-call-status-text" role="status"></p>
            </div>
            <video class="dm-local-video" autoplay playsinline muted hidden></video>
          </div>
          <section class="dm-call-subtitles" aria-labelledby="dmCallCaptionsTitle" tabindex="0">
            <h2 id="dmCallCaptionsTitle">${text("Живи преведени субтитри")}</h2>
            <p class="dm-call-caption-status community-status" role="status"></p>
            <div class="dm-call-captions" role="log"></div>
          </section>
        </div>
      </section>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);

  const element = (tag, className, content) => {
    const node = document.createElement(tag);
    node.className = className;
    if (content != null) node.textContent = content;
    return node;
  };

  const initials = (name) => Array.from(name?.trim() || "?")[0].toLocaleUpperCase();
  const uiLanguage = () => document.documentElement.lang || "bg";
  const timeLabel = (value, options) => {
    const date = new Date(value);
    return value && !Number.isNaN(date.getTime())
      ? date.toLocaleString(uiLanguage(), options)
      : "";
  };
  const shortTime = (value) => timeLabel(value, { hour: "numeric", minute: "2-digit" });

  const playPing = () => {
    try {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.09);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.24);
    } catch {}
  };

  const prepareAttachment = async (file) => {
    if (!file) return null;
    if (String(file.type || "").startsWith("image/") && file.type !== "image/gif") {
      try {
        const bitmap = await createImageBitmap(file);
        const maxSide = 1080;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        let quality = 0.78;
        let dataUrl = canvas.toDataURL("image/jpeg", quality);
        while (dataUrl.length > 460_000 && quality > 0.3) {
          quality -= 0.12;
          dataUrl = canvas.toDataURL("image/jpeg", quality);
        }
        return {
          name: file.name.replace(/\.[^.]+$/, ".jpg"),
          mimeType: "image/jpeg",
          dataUrl,
        };
      } catch {}
    }
    if (file.size > 350 * 1024) {
      throw new Error(text("Файлът (не-снимка) трябва да е до 350 KB."));
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(text("Файлът не можа да се прочете.")));
      reader.readAsDataURL(file);
    });
    return { name: file.name, mimeType: file.type || "application/octet-stream", dataUrl };
  };

  const translationCache = new Map();
  const translateMessage = async (raw) => {
    const targetLang = globalThis.NovariumLocale?.language || uiLanguage();
    const key = `${targetLang}::${raw}`;
    if (translationCache.has(key)) return translationCache.get(key);
    try {
      const res = await fetch("/api/dm/translate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: raw, targetLang }),
      });
      if (!res.ok) return { translated: raw, sameLanguage: true, unavailable: true };
      const data = await res.json();
      if (!data.unavailable) translationCache.set(key, data);
      return data;
    } catch {
      return { translated: raw, sameLanguage: true, unavailable: true };
    }
  };

  const status = (msg) => ($(".share-status").textContent = msg || "");
  const dmStatus = (msg) => ($(".dm-status").textContent = msg || "");

  let activeTab = "feed";
  let activeCategory = "";
  let lastFeedData = { posts: [], categories: [] };
  let activePeer = null; // { id, name, initials }
  let pollTimer = null;

  const loadFeed = async () => {
    if (feedBusy) return;
    const request = ++feedRequest;
    status(text("Зареждане…"));
    try {
      const data = await call("GET");
      if (request !== feedRequest) return;
      renderFeed(data);
      status("");
    } catch (err) {
      if (request === feedRequest) status(err.message);
    }
  };

  const setTab = (tab) => {
    if (activeTab === "media" && tab !== "media") stopLiveMedia();
    activeTab = tab;
    dialog.querySelectorAll(".community-tab").forEach((btn) => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    dialog.querySelectorAll(".community-pane").forEach((pane) => {
      pane.hidden = pane.dataset.pane !== tab;
    });
    if (tab === "chat") {
      setToolbarBadge(false);
      void loadChatDirectory();
      if (activePeer) {
        void loadRoomMessages();
        startRoomPolling();
      }
    } else {
      clearInterval(pollTimer);
      if (!$(".dm-call-overlay").hidden) closeCallOverlay();
      else stopRecognition();
    }
    if (tab === "feed") void loadFeed();
    if (tab === "media") void loadMedia();
    if (tab === "market") void loadMarket();
    if (tab === "services") void loadServices();
  };

  const servicesStatus = (msg) => {
    const el = $(".services-status");
    if (el) el.textContent = msg || "";
  };

  let lastServicesData = { items: [] };
  const renderServices = (data = lastServicesData) => {
    lastServicesData = data;
    const items = (data.items || []).filter((i) => i.kind === "service" || i.category === "services");
    const q = ($(".services-search")?.value || "").trim().toLowerCase();
    const visible = items.filter(
      (i) =>
        !q ||
        String(i.title).toLowerCase().includes(q) ||
        String(i.city || "").toLowerCase().includes(q) ||
        String(i.description).toLowerCase().includes(q),
    );
    const grid = $(".services-grid");
    if (!grid) return;
    if (!visible.length) {
      grid.innerHTML = `<p style="opacity:0.75;">${text("Все още няма публикувани услуги. Бъди първият специалист в Центъра за услуги!")}</p>`;
      return;
    }
    grid.replaceChildren(
      ...visible.map((item) => {
        const card = document.createElement("article");
        card.style.cssText =
          "padding:12px;border-radius:14px;background:rgba(17,18,58,0.92);border:1px solid rgba(0,240,255,0.3);display:flex;flex-direction:column;gap:8px;";
        if (item.imageDataUrl) {
          const img = document.createElement("img");
          img.src = item.imageDataUrl;
          img.alt = item.title;
          img.style.cssText = "width:100%;height:140px;object-fit:cover;border-radius:10px;";
          card.appendChild(img);
        }
        const title = document.createElement("strong");
        title.textContent = item.title;
        const meta = document.createElement("div");
        meta.style.cssText = "font-size:0.95rem;font-weight:800;color:#00f0ff;";
        meta.textContent = `${item.price} ${item.currency}${item.city ? ` · 📍 ${item.city}` : ""}`;
        const desc = document.createElement("p");
        desc.style.cssText = "margin:0;font-size:0.84rem;opacity:0.85;";
        desc.textContent = item.description || "";
        const seller = document.createElement("small");
        seller.style.opacity = "0.75";
        seller.textContent = `🛠️ ${item.sellerName}`;
        const row = document.createElement("div");
        row.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;";
        if (!item.mine) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "primary";
          btn.style.cssText = "flex:1;padding:6px 10px;font-size:0.82rem;";
          btn.textContent = `💬 ${text("Заяви / Пиши")}`;
          btn.addEventListener("click", () => {
            setTab("chat");
            void openRoom({ id: item.sellerId, name: item.sellerName, initials: item.sellerInitials });
          });
          row.appendChild(btn);
        }
        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.style.cssText = "padding:6px 10px;font-size:0.82rem;";
        shareBtn.textContent = "📣";
        shareBtn.addEventListener("click", () =>
          void shareToSocials({
            title: `🛠️ ${item.title} — ${item.price} ${item.currency}`,
            body: `${item.city ? `📍 ${item.city} · ` : ""}${item.description || "Виж в Центъра за услуги на NovariumAI!"}`,
            url: "https://novariumai.com/",
          }),
        );
        row.appendChild(shareBtn);
        if (item.canDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.style.cssText = "padding:6px 10px;font-size:0.82rem;";
          delBtn.textContent = "✕";
          delBtn.addEventListener("click", async () => {
            const r = await fetch(`/api/market/${encodeURIComponent(item.id)}`, {
              method: "DELETE",
              credentials: "same-origin",
            });
            if (r.ok) renderServices(await r.json());
          });
          row.appendChild(delBtn);
        }
        card.append(title, meta, desc, seller, row);
        return card;
      }),
    );
  };

  const loadServices = async () => {
    servicesStatus(text("Зареждане…"));
    try {
      const r = await fetch("/api/market", { credentials: "same-origin" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при зареждане."));
      servicesStatus("");
      renderServices(d);
    } catch (err) {
      servicesStatus(err.message);
    }
  };

  $(".services-search")?.addEventListener("input", () => renderServices(lastServicesData));

  $(".services-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    servicesStatus(text("Публикуване…"));
    try {
      const file = form.elements.file?.files?.[0] || null;
      const att = file ? await prepareAttachment(file) : null;
      const r = await fetch("/api/market", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "service",
          category: "services",
          title: form.elements.title.value,
          city: form.elements.city.value,
          price: form.elements.price.value,
          currency: form.elements.currency.value,
          description: form.elements.description.value,
          imageDataUrl: att?.dataUrl || "",
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при публикуване."));
      form.reset();
      servicesStatus(text("✓ Услугата е публикувана в Центъра за услуги!"));
      renderServices(d);
    } catch (err) {
      servicesStatus(err.message);
    }
  });

  let lastMarketData = { items: [], categories: [] };
  const marketStatus = (msg) => {
    const el = $(".market-status");
    if (el) el.textContent = msg || "";
  };

  const renderMarket = (data = lastMarketData) => {
    lastMarketData = data;
    const { items = [], categories = [] } = data;
    const sel = $('.market-form select[name="category"]');
    if (sel && !sel.options.length && categories.length) {
      for (const c of categories) {
        const opt = document.createElement("option");
        opt.value = c.id;
        opt.textContent = text(c.label);
        sel.appendChild(opt);
      }
    }
    const q = ($(".market-search")?.value || "").trim().toLowerCase();
    const visible = items.filter(
      (i) => !q || String(i.title).toLowerCase().includes(q) || String(i.description).toLowerCase().includes(q),
    );
    const grid = $(".market-grid");
    if (!grid) return;
    if (!visible.length) {
      grid.innerHTML = `<p style="opacity:0.75;">${text("Все още няма продукти. Бъди първият магазин в Novarium Пазар!")}</p>`;
      return;
    }
    grid.replaceChildren(
      ...visible.map((item) => {
        const card = document.createElement("article");
        card.style.cssText =
          "padding:12px;border-radius:14px;background:rgba(17,18,58,0.92);border:1px solid rgba(123,92,255,0.32);display:flex;flex-direction:column;gap:8px;";
        if (item.imageDataUrl) {
          const img = document.createElement("img");
          img.src = item.imageDataUrl;
          img.alt = item.title;
          img.style.cssText = "width:100%;height:150px;object-fit:cover;border-radius:10px;";
          card.appendChild(img);
        }
        const title = document.createElement("strong");
        title.textContent = item.title;
        const price = document.createElement("div");
        price.style.cssText = "font-size:1.05rem;font-weight:800;color:#00f0ff;";
        price.textContent = `${item.price} ${item.currency}`;
        const desc = document.createElement("p");
        desc.style.cssText = "margin:0;font-size:0.84rem;opacity:0.85;";
        desc.textContent = item.description || "";
        const seller = document.createElement("small");
        seller.style.opacity = "0.75";
        seller.textContent = `👤 ${item.sellerName}`;
        const row = document.createElement("div");
        row.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;";
        if (!item.mine) {
          const buyBtn = document.createElement("button");
          buyBtn.type = "button";
          buyBtn.className = "primary";
          buyBtn.style.cssText = "flex:1;padding:6px 10px;font-size:0.82rem;";
          buyBtn.textContent = `💬 ${text("Пиши")}`;
          buyBtn.addEventListener("click", () => {
            setTab("chat");
            void openRoom({ id: item.sellerId, name: item.sellerName, initials: item.sellerInitials });
          });
          row.appendChild(buyBtn);
        }
        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.style.cssText = "padding:6px 10px;font-size:0.82rem;";
        shareBtn.textContent = "📣";
        shareBtn.addEventListener("click", () =>
          void shareToSocials({
            title: `${item.title} — ${item.price} ${item.currency}`,
            body: item.description || "Виж в Novarium Пазар!",
            url: "https://novariumai.com/",
          }),
        );
        row.appendChild(shareBtn);
        if (item.canDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.style.cssText = "padding:6px 10px;font-size:0.82rem;";
          delBtn.textContent = "✕";
          delBtn.addEventListener("click", async () => {
            const r = await fetch(`/api/market/${encodeURIComponent(item.id)}`, {
              method: "DELETE",
              credentials: "same-origin",
            });
            if (r.ok) renderMarket(await r.json());
          });
          row.appendChild(delBtn);
        }
        card.append(title, price, desc, seller, row);
        return card;
      }),
    );
  };

  const loadMarket = async () => {
    marketStatus(text("Зареждане…"));
    try {
      const r = await fetch("/api/market", { credentials: "same-origin" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при зареждане."));
      marketStatus("");
      renderMarket(d);
    } catch (err) {
      marketStatus(err.message);
    }
  };

  $(".market-search")?.addEventListener("input", () => renderMarket(lastMarketData));

  $(".market-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    marketStatus(text("Публикуване…"));
    try {
      const file = form.elements.file?.files?.[0] || null;
      const att = file ? await prepareAttachment(file) : null;
      const r = await fetch("/api/market", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.elements.title.value,
          price: form.elements.price.value,
          currency: form.elements.currency.value,
          category: form.elements.category.value,
          description: form.elements.description.value,
          imageDataUrl: att?.dataUrl || "",
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при публикуване."));
      form.reset();
      marketStatus(text("✓ Продуктът е добавен в Novarium Пазар!"));
      renderMarket(d);
    } catch (err) {
      marketStatus(err.message);
    }
  });

  const shareToSocials = async ({ title = "NovariumAI", body = "", url = "https://novariumai.com/" } = {}) => {
    const shareText = `${title ? `${title}\n` : ""}${body ? `${body}\n` : ""}${url}`.trim();
    if (navigator.share) {
      try {
        await navigator.share({ title: title || "NovariumAI", text: body || title, url });
        return;
      } catch {}
    }
    const existing = document.querySelector(".nv-social-share-bar");
    if (existing) existing.remove();
    const modal = document.createElement("div");
    modal.className = "nv-social-share-bar";
    modal.style.cssText =
      "position:fixed;inset:0;z-index:320;background:rgba(5,6,15,0.78);display:flex;align-items:center;justify-content:center;padding:16px;";
    const encUrl = encodeURIComponent(url);
    const encText = encodeURIComponent(shareText);
    modal.innerHTML = `
      <div style="width:100%;max-width:360px;padding:16px;border-radius:16px;background:#11123a;border:1px solid rgba(0,240,255,0.45);color:#fff;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <strong>📣 ${text("Сподели в социалните мрежи")}</strong>
          <button type="button" class="nv-ss-close" style="border:0;background:transparent;color:#fff;font-size:1.1rem;cursor:pointer;">✕</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <a target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${encUrl}&quote=${encText}" style="padding:9px;border-radius:10px;background:#1877f2;color:#fff;text-align:center;text-decoration:none;font-weight:700;">Facebook</a>
          <a target="_blank" rel="noopener" href="https://wa.me/?text=${encText}" style="padding:9px;border-radius:10px;background:#25d366;color:#05060f;text-align:center;text-decoration:none;font-weight:700;">WhatsApp</a>
          <a target="_blank" rel="noopener" href="https://t.me/share/url?url=${encUrl}&text=${encText}" style="padding:9px;border-radius:10px;background:#229ed9;color:#fff;text-align:center;text-decoration:none;font-weight:700;">Telegram</a>
          <a target="_blank" rel="noopener" href="viber://forward?text=${encText}" style="padding:9px;border-radius:10px;background:#7360f2;color:#fff;text-align:center;text-decoration:none;font-weight:700;">Viber</a>
          <a target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=${encText}" style="padding:9px;border-radius:10px;background:#111;color:#fff;border:1px solid rgba(255,255,255,0.25);text-align:center;text-decoration:none;font-weight:700;">X / Twitter</a>
          <a target="_blank" rel="noopener" href="https://www.linkedin.com/sharing/share-offsite/?url=${encUrl}" style="padding:9px;border-radius:10px;background:#0a66c2;color:#fff;text-align:center;text-decoration:none;font-weight:700;">LinkedIn</a>
        </div>
        <button type="button" class="nv-ss-copy primary">📋 ${text("Копирай за Instagram / TikTok")}</button>
      </div>`;
    modal.querySelector(".nv-ss-close")?.addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (ev) => {
      if (ev.target === modal) modal.remove();
    });
    modal.querySelector(".nv-ss-copy")?.addEventListener("click", async (ev) => {
      try {
        await navigator.clipboard.writeText(shareText);
        ev.currentTarget.textContent = `✓ ${text("Копирано! Постави в Instagram / TikTok")}`;
      } catch {}
    });
    document.body.appendChild(modal);
  };

  const mediaStatus = (msg) => {
    const el = $(".media-status");
    if (el) el.textContent = msg || "";
  };

  // Only official, explicitly listed sources. Media travels directly from the
  // broadcaster to the browser; Novarium does not proxy, record or rebroadcast it.
  const liveStations = {
    tv: [
      { name: "France 24 · English", videoId: "HvZt-nh9sGg", source: "https://www.france24.com/en/live" },
      { name: "France 24 · Français", videoId: "a47ckXKZjxI", source: "https://www.france24.com/fr/direct" },
      { name: "NASA · ISS Live", videoId: "M3HKLzjvKPc", source: "https://www.nasa.gov/live/" },
      { name: "DW News · Live", videoId: "LuKwFajn37U", source: "https://www.dw.com/en/live-tv/channel-english" },
      { name: "Al Jazeera · Live", videoId: "gCNeDWCI0vo", source: "https://www.aljazeera.com/live" },
      { name: "Sky News · Live", videoId: "YDvsBbKfLPA", source: "https://news.sky.com/watch-live" },
      { name: "Euronews · Live", videoId: "pykpO5kQJ98", source: "https://www.euronews.com/live" },
    ],
    radio: [
      { name: "БГ Радио", stream: "https://play.global.audio/bgradio128", source: "https://www.bgradio.bg/player" },
      { name: "Радио 1", stream: "https://play.global.audio/radio1128", source: "https://www.radio1.bg/player" },
      { name: "Радио Energy", stream: "https://play.global.audio/nrj128", source: "https://www.radioenergy.bg/player" },
      { name: "Радио Вероника", stream: "https://play.global.audio/veronika128", source: "https://www.radioveronika.bg/" },
      { name: "Радио City", stream: "https://play.global.audio/city128", source: "https://www.city.bg/" },
      { name: "Радио 1 Рок", stream: "https://play.global.audio/radio1rock128", source: "https://www.radio1rock.bg/" },
      { name: "Радио Nova", stream: "https://play.global.audio/nova128", source: "https://www.radionova.bg/" },
      { name: "Радио Nova News", stream: "https://play.global.audio/novanews.mp3", source: "https://nova.bg/novanews" },
      { name: "Авторадио", stream: "https://play.global.audio/avtoradio.mp3", source: "https://www.avtoradio.bg/" },
      { name: "Дарик Радио", stream: "https://a1.asurahosting.com:8360/radio.mp3", source: "https://darikradio.bg/listen" },
      { name: "bTV Radio", stream: "https://cdn.bweb.bg/radio/btv-radio.mp3", source: "https://btvradio.bg/" },
      { name: "Радио N-JOY", stream: "https://cdn.bweb.bg/radio/njoy.mp3", source: "https://www.njoy.bg/" },
      { name: "Z-Rock", stream: "https://cdn.bweb.bg/radio/z-rock.mp3", source: "https://www.zrockradio.bg/" },
      { name: "Jazz FM", stream: "https://cdn.bweb.bg/radio/jazz-fm.mp3", source: "https://jazzfm.bg/" },
      { name: "Classic FM", stream: "https://cdn.bweb.bg/radio/classic-fm.mp3", source: "https://classicfm.bg/" },
      { name: "FIP", stream: "https://icecast.radiofrance.fr/fip-midfi.mp3?id=openapi", source: "https://www.radiofrance.fr/fip" },
      { name: "FIP Jazz", stream: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3?id=openapi", source: "https://www.radiofrance.fr/fip/webradio/fip-jazz" },
      { name: "FIP Monde", stream: "https://icecast.radiofrance.fr/fipworld-midfi.mp3?id=openapi", source: "https://www.radiofrance.fr/fip/webradio/fip-monde" },
      { name: "KEXP", stream: "https://kexp.streamguys1.com/kexp160.aac", source: "https://www.kexp.org/listen/" },
    ],
  };
  const liveDirectory = [
    ["БНТ 1", "https://tv.bnt.bg/bnt1"], ["БНТ 2", "https://tv.bnt.bg/bnt2"],
    ["БНТ 3", "https://tv.bnt.bg/bnt3"], ["БНТ 4", "https://tv.bnt.bg/bnt4"],
    ["NOVA", "https://nova.bg/live"], ["NOVA News", "https://nova.bg/novanews/live"],
    ["bTV", "https://btvplus.bg/live/"], ["Bulgaria ON AIR", "https://www.bgonair.bg/tvonline"],
    ["Euronews BG", "https://euronewsbulgaria.com/live"], ["БНР Хоризонт", "https://player.bnr.bg/"],
    ["БНР Христо Ботев", "https://player.bnr.bg/?program=hristo-botev"], ["Радио Витоша", "https://www.radiovitosha.com/"],
    ["Радио Веселина", "https://www.radioveselina.bg/"], ["Magic FM", "https://www.magic.bg/"],
    ["DW News", "https://www.dw.com/en/live-tv/channel-english"],
    ["Euronews", "https://www.euronews.com/live"], ["Al Jazeera", "https://www.aljazeera.com/live"],
    ["Sky News", "https://news.sky.com/watch-live"], ["Bloomberg TV", "https://www.bloomberg.com/live"],
    ["YouTube Live", "https://www.youtube.com/live"], ["Plex Live TV", "https://watch.plex.tv/live-tv"],
    ["Pluto TV", "https://pluto.tv/"], ["Radio Garden", "https://radio.garden/"], ["TuneIn Radio", "https://tunein.com/radio/home/"],
  ];
  let liveKind = "tv";
  let liveButton;
  let liveTimer;
  const stopLiveMedia = () => {
    clearTimeout(liveTimer);
    const player = $(".media-live-player");
    const audio = player.querySelector("audio");
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    player.replaceChildren();
    $(".media-live-now").hidden = true;
    $(".media-live-status").textContent = "";
    liveButton?.setAttribute("aria-pressed", "false");
    liveButton = undefined;
  };
  const playLiveMedia = (station, button) => {
    stopLiveMedia();
    liveButton = button;
    liveButton.setAttribute("aria-pressed", "true");
    const player = $(".media-live-player");
    const status = $(".media-live-status");
    $(".media-live-name").textContent = station.name;
    $(".media-live-source").href = station.source;
    $(".media-live-now").hidden = false;
    if (station.videoId) {
      const frame = element("iframe", "media-live-video");
      frame.title = station.name;
      frame.allow = "encrypted-media; picture-in-picture; fullscreen";
      frame.allowFullscreen = true;
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(station.videoId)}?playsinline=1`;
      status.textContent = text("Натисни Play. Ако каналът не тръгне, отвори официалния източник.");
      player.append(frame);
      return;
    }
    const audio = element("audio", "media-live-audio");
    audio.controls = true;
    audio.preload = "none";
    audio.setAttribute("aria-label", station.name);
    const report = (message) => {
      if (audio.parentElement !== player) return;
      clearTimeout(liveTimer);
      status.textContent = text(message);
    };
    audio.addEventListener("playing", () => report("Радиото свири."));
    audio.addEventListener("error", () => report("Потокът не тръгна. Опитай официалния източник."));
    audio.src = station.stream;
    player.append(audio);
    status.textContent = text("Свързване с радиото…");
    liveTimer = setTimeout(() => report("Радиото се бави. Можеш да опиташ официалния източник."), 12000);
    audio.play().catch(() => {
      if (audio.error) report("Потокът не тръгна. Опитай официалния източник.");
      else report("Натисни Play, за да пуснеш радиото.");
    });
  };
  const renderLiveStations = () => {
    for (const button of dialog.querySelectorAll("[data-live-kind]")) {
      button.setAttribute("aria-pressed", String(button.dataset.liveKind === liveKind));
    }
    $(".media-live-stations").replaceChildren(...liveStations[liveKind].map((station) => {
      const button = element("button", "media-live-station", station.name);
      button.type = "button";
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => playLiveMedia(station, button));
      return button;
    }));
  };
  for (const button of dialog.querySelectorAll("[data-live-kind]")) {
    button.addEventListener("click", () => {
      if (button.dataset.liveKind === liveKind) return;
      stopLiveMedia();
      liveKind = button.dataset.liveKind;
      renderLiveStations();
    });
  }
  $(".media-live-stop").addEventListener("click", () => {
    const button = liveButton;
    stopLiveMedia();
    button?.focus();
  });
  $(".media-live-links").replaceChildren(...liveDirectory.map(([name, source]) => {
    const link = element("a", "", name);
    link.href = source;
    link.target = "_blank";
    link.rel = "noopener";
    return link;
  }));
  renderLiveStations();

  const renderMedia = (videos = []) => {
    const list = $(".media-list");
    if (!list) return;
    if (!videos.length) {
      list.innerHTML = `<p style="opacity:0.75;">${text("Все още няма видеа. Бъди първият канал в Novarium Медия!")}</p>`;
      return;
    }
    list.replaceChildren(
      ...videos.map((v) => {
        const card = document.createElement("article");
        card.style.cssText =
          "padding:12px;border-radius:14px;background:rgba(17,18,58,0.9);border:1px solid rgba(123,92,255,0.32);display:flex;flex-direction:column;gap:8px;";
        let playerEl;
        if (v.kind === "upload" && v.mediaUrl) {
          playerEl = document.createElement("video");
          playerEl.src = v.mediaUrl;
          playerEl.controls = true;
          playerEl.playsInline = true;
          playerEl.preload = "metadata";
          playerEl.style.cssText = "width:100%;max-height:360px;border-radius:10px;background:#000;";
        } else if (v.kind === "live" && v.liveRoomId) {
          playerEl = document.createElement("button");
          playerEl.type = "button";
          playerEl.className = "primary";
          playerEl.style.cssText = "padding:16px;border-radius:12px;background:linear-gradient(135deg,#b91c1c,#7b5cff);font-size:1rem;font-weight:800;";
          playerEl.textContent = `🔴 ${text("НА ЖИВО — Натисни, за да гледаш стрийма")}`;
          playerEl.addEventListener("click", () => void openNativeCall(v.liveRoomId, true, false));
        } else {
          playerEl = document.createElement("iframe");
          playerEl.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.youtubeId)}`;
          playerEl.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
          playerEl.allowFullscreen = true;
          playerEl.style.cssText = "width:100%;aspect-ratio:16/9;border:0;border-radius:10px;background:#000;";
        }
        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const title = document.createElement("strong");
        title.style.flex = "1 1 auto";
        title.textContent = v.title || v.channelName;
        const subBtn = document.createElement("button");
        subBtn.type = "button";
        subBtn.className = v.subscribed ? "avatar-role-chip is-active" : "avatar-role-chip";
        subBtn.textContent = `${v.subscribed ? "✓" : "🔔"} ${v.channelName} (${v.subscribersCount || 0})`;
        subBtn.addEventListener("click", async () => {
          const r = await fetch(`/api/media/channels/${encodeURIComponent(v.channelId)}/subscribe`, {
            method: "POST",
            credentials: "same-origin",
          });
          if (r.ok) renderMedia((await r.json()).videos);
        });
        const likeBtn = document.createElement("button");
        likeBtn.type = "button";
        likeBtn.textContent = `${v.liked ? "❤️" : "🤍"} ${v.likesCount || 0}`;
        likeBtn.addEventListener("click", async () => {
          const r = await fetch(`/api/media/${encodeURIComponent(v.id)}/like`, {
            method: "POST",
            credentials: "same-origin",
          });
          if (r.ok) renderMedia((await r.json()).videos);
        });
        const shareMediaBtn = document.createElement("button");
        shareMediaBtn.type = "button";
        shareMediaBtn.textContent = `📣 ${text("Сподели")}`;
        shareMediaBtn.addEventListener("click", () =>
          void shareToSocials({
            title: v.title || v.channelName,
            body: `📺 ${v.title || v.channelName} — гледай в NovariumAI!`,
            url: v.mediaUrl || (v.youtubeId ? `https://youtu.be/${v.youtubeId}` : "https://novariumai.com/"),
          }),
        );
        head.append(title, subBtn, likeBtn, shareMediaBtn);
        if (v.canDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.textContent = text("Изтрий");
          delBtn.addEventListener("click", async () => {
            const r = await fetch(`/api/media/${encodeURIComponent(v.id)}`, {
              method: "DELETE",
              credentials: "same-origin",
            });
            if (r.ok) renderMedia((await r.json()).videos);
          });
          head.appendChild(delBtn);
        }
        card.append(playerEl, head);
        return card;
      }),
    );
  };

  const loadMedia = async () => {
    mediaStatus(text("Зареждане…"));
    try {
      const r = await fetch("/api/media", { credentials: "same-origin" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при зареждане."));
      mediaStatus("");
      renderMedia(d.videos || []);
    } catch (err) {
      mediaStatus(err.message);
    }
  };

  $(".media-upload-input")?.addEventListener("change", async (e) => {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      mediaStatus(text("Видеото трябва да е до 50 MB."));
      return;
    }
    const title = globalThis.prompt?.(text("Заглавие на видеото:"))?.trim() || file.name.replace(/\.[^.]+$/, "");
    mediaStatus(text("Качване на видеото в Novarium Стрийминг…"));
    try {
      const r = await fetch("/api/media/upload", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": file.type || "video/mp4",
          "X-Video-Title": encodeURIComponent(title),
        },
        body: file,
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при качване."));
      e.currentTarget.value = "";
      mediaStatus(text("✓ Видеото е качено и готово за гледане!"));
      renderMedia(d.videos || []);
    } catch (err) {
      mediaStatus(err.message);
    }
  });

  $(".media-go-live-btn")?.addEventListener("click", async () => {
    const title = globalThis.prompt?.(text("Име на живото излъчване:"))?.trim() || text("🔴 На живо в NovariumAI");
    const liveRoomId = `live_${Math.random().toString(36).slice(2, 12)}`;
    mediaStatus(text("Стартиране на живо излъчване…"));
    try {
      const r = await fetch("/api/media/live", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, liveRoomId }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при стартиране."));
      mediaStatus(text("🔴 Ти си НА ЖИВО!"));
      renderMedia(d.videos || []);
      void openNativeCall(liveRoomId, true, true);
    } catch (err) {
      mediaStatus(err.message);
    }
  });

  $(".media-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    mediaStatus(text("Публикуване…"));
    try {
      const r = await fetch("/api/media", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoUrl: form.elements.videoUrl.value,
          title: form.elements.title.value,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || text("Грешка при публикуване."));
      form.elements.videoUrl.value = "";
      form.elements.title.value = "";
      mediaStatus(text("✓ Видеото е публикувано в канала ти."));
      renderMedia(d.videos || []);
    } catch (err) {
      mediaStatus(err.message);
    }
  });

  dialog.querySelectorAll(".community-tab").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  const call = async (method, path = "", body) => {
    const res = await fetch(`/api/community${path}`, {
      method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || text("Нещо се обърка."));
    return data;
  };

  let feedBusy = false;
  let feedRequest = 0;

  const updateFeed = async (method, path, body, onSuccess) => {
    if (feedBusy) return;
    feedBusy = true;
    feedRequest += 1;
    status(text("Запазване…"));
    try {
      const data = await call(method, path, typeof body === "function" ? await body() : body);
      onSuccess?.();
      renderFeed(data);
      status("");
    } catch (err) {
      status(err.message);
    } finally {
      feedBusy = false;
    }
  };

  const renderFeed = (data = lastFeedData) => {
    lastFeedData = data;
    const { posts = [], categories = [] } = data;
    const select = $('.community-form select[name="category"]');
    const filterBar = $(".community-filters");
    if (!select.options.length && categories.length) {
      for (const cat of categories) {
        const opt = element("option", "", text(cat.label));
        opt.value = cat.id;
        select.append(opt);
      }
      for (const { id, label } of [{ id: "", label: "Всички" }, ...categories]) {
        const btn = element("button", "", text(label));
        btn.type = "button";
        btn.dataset.category = id;
        btn.addEventListener("click", () => {
          activeCategory = id;
          renderFeed();
        });
        filterBar.append(btn);
      }
    }
    for (const btn of filterBar.children) {
      btn.setAttribute("aria-pressed", String(btn.dataset.category === activeCategory));
    }

    const visiblePosts = activeCategory ? posts.filter((post) => post.category === activeCategory) : posts;
    const catMap = new Map(categories.map(({ id, label }) => [id, text(label)]));
    const list = $(".community-list");
    const previous = new Map(Array.from(list.children, (card) => [card.dataset.postId, card]));
    const focused = document.activeElement;
    const focusedId = focused?.closest("[data-post-id]")?.dataset.postId;
    const focusedControl = focused?.dataset.postControl;

    const cards = visiblePosts.map((post) => {
      const old = previous.get(post.id);
      const version = JSON.stringify(post);
      if (old?.postVersion === version) return old;
      const path = `/${encodeURIComponent(post.id)}`;
      const card = element("li", "community-post");
      card.dataset.postId = post.id;
      card.postVersion = version;
      const article = element("article", "");
      const author = post.author || text("Потребител");
      const header = element("header", "community-post-head");
      const avatar = element("span", "community-avatar", initials(author));
      avatar.setAttribute("aria-hidden", "true");
      const metadata = element("div", "");
      const date = timeLabel(post.createdAt, { dateStyle: "medium", timeStyle: "short" });
      const category = catMap.get(post.category) || post.category;
      metadata.append(element("strong", "", author), element("small", "", [category, date].filter(Boolean).join(" · ")));
      header.append(avatar, metadata);
      article.append(header);
      if (post.hidden) article.append(element("small", "", text("Скрита публикация")));
      if (post.title) article.append(element("h2", "community-post-title", post.title));
      if (post.body) article.append(element("p", "community-post-body", post.body));
      if (post.attachment?.dataUrl) {
        if (String(post.attachment.mimeType || "").startsWith("image/")) {
          const img = element("img", "community-post-image");
          img.src = post.attachment.dataUrl;
          img.alt = post.attachment.name || text("Снимка");
          img.loading = "lazy";
          article.append(img);
        } else {
          const link = element("a", "community-post-file", post.attachment.name || text("Изтегли файл"));
          link.href = post.attachment.dataUrl;
          link.download = post.attachment.name || "file";
          article.append(link);
        }
      }

      const comments = post.comments || [];
      const counts = element("p", "community-post-counts");
      counts.append(
        element("span", "", `${text("Харесвания")} · ${post.likesCount || 0}`),
        element("span", "", `${text("Коментари")} · ${comments.length}`),
      );
      article.append(counts);
      const actions = element("div", "community-post-actions");
      const action = (id, label, symbol, handler) => {
        const btn = element("button", "");
        btn.type = "button";
        btn.dataset.postControl = id;
        btn.innerHTML = icon(symbol);
        btn.append(document.createTextNode(text(label)));
        btn.addEventListener("click", handler);
        actions.append(btn);
        return btn;
      };
      const like = action("like", "Харесай", "heart", () => void updateFeed("POST", `${path}/like`));
      like.setAttribute("aria-pressed", String(Boolean(post.liked)));

      const discussion = element("section", "community-comments");
      discussion.id = `community-comments-${post.id}`;
      discussion.hidden = old?.querySelector(".community-comments")?.hidden ?? true;
      const commentButton = action("comments", "Коментирай", "comment", () => {
        discussion.hidden = !discussion.hidden;
        commentButton.setAttribute("aria-expanded", String(!discussion.hidden));
        if (!discussion.hidden) discussion.querySelector("input")?.focus();
      });
      commentButton.setAttribute("aria-expanded", String(!discussion.hidden));
      commentButton.setAttribute("aria-controls", discussion.id);
      action("share", "Сподели", "share", () => void shareToSocials({
        title: post.title || "NovariumAI",
        body: post.body || "",
        url: "https://novariumai.com/",
      }));
      if (post.canDelete) {
        action("delete", "Изтрий", "trash", () => {
          if (globalThis.confirm(text("Да изтрия ли тази публикация?"))) void updateFeed("DELETE", path);
        });
      }
      if (!post.mine) {
        const report = action("report", post.reported ? "Докладвано" : "Докладвай", "flag", () =>
          void updateFeed("POST", `${path}/report`),
        );
        report.disabled = Boolean(post.reported);
      }
      article.append(actions);
      if (comments.length) {
        const entries = element("ul", "community-comment-list");
        for (const comment of comments) {
          const row = element("li", "");
          row.append(
            element("strong", "", comment.author),
            element("small", "", timeLabel(comment.createdAt, { dateStyle: "medium", timeStyle: "short" })),
            element("p", "", comment.text),
          );
          entries.append(row);
        }
        discussion.append(entries);
      }
      const form = element("form", "community-comment-form");
      const input = element("input", "");
      input.placeholder = text("Напиши коментар…");
      input.setAttribute("aria-label", input.placeholder);
      input.required = true;
      input.minLength = 2;
      input.maxLength = data.limits?.commentMax || 400;
      input.dataset.postControl = "comment-input";
      input.value = old?.querySelector(".community-comment-form input")?.value || "";
      const submit = element("button", "community-primary", text("Изпрати"));
      form.append(input, submit);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const comment = input.value.trim();
        if (comment.length < 2) return;
        void updateFeed("POST", `${path}/comments`, { text: comment }, () => {
          if (input.value.trim() === comment) input.value = "";
        });
      });
      discussion.append(form);
      article.append(discussion);
      card.append(article);
      return card;
    });
    if (cards.length) {
      list.replaceChildren(...cards);
      if (focusedId && focusedControl) {
        cards.find((card) => card.dataset.postId === focusedId)
          ?.querySelector(`[data-post-control="${focusedControl}"]`)?.focus({ preventScroll: true });
      }
    } else {
      list.replaceChildren(element("li", "community-empty", text("Все още няма публикации в тази тема.")));
    }
  };

  $('.community-form input[name="file"]').addEventListener("change", (event) => {
    $(".community-file-name").textContent = event.currentTarget.files?.[0]?.name || "";
  });

  $(".community-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const file = form.elements.file.files?.[0];
    const body = form.elements.body.value.trim();
    if (!body && !file) {
      status(text("Напиши нещо или прикачи снимка/файл."));
      return;
    }
    const category = form.elements.category.value;
    void updateFeed("POST", "", async () => ({
      category,
      body,
      attachment: file ? await prepareAttachment(file) : null,
    }), () => {
      if (form.elements.body.value.trim() === body) form.elements.body.value = "";
      if (form.elements.file.files?.[0] === file) {
        form.elements.file.value = "";
        $(".community-file-name").textContent = "";
      }
    });
  });

  // Chat drafts stay with their conversations while the dialog is open.
  const drafts = new Map();
  const composer = $(".dm-composer");
  const chatPane = $('[data-pane="chat"]');
  const messagesBox = $(".dm-messages");
  const sendBtn = $(".dm-send");
  let lastRoomMessages = null;
  let roomRequest = 0;
  const pendingSends = new Set();

  const getDraft = (id) => {
    if (!drafts.has(id)) drafts.set(id, { body: "", file: null });
    return drafts.get(id);
  };

  const syncComposer = () => {
    const draft = activePeer ? getDraft(activePeer.id) : null;
    $(".dm-file-name").textContent = draft?.file?.name || "";
    $(".dm-attachment-preview").hidden = !draft?.file;
    sendBtn.disabled = !draft || pendingSends.has(activePeer.id) || !(draft.body.trim() || draft.file);
  };

  composer.elements.body.addEventListener("input", () => {
    if (!activePeer) return;
    getDraft(activePeer.id).body = composer.elements.body.value;
    syncComposer();
  });
  composer.elements.file.addEventListener("change", () => {
    if (!activePeer) return;
    const file = composer.elements.file.files?.[0];
    if (file) getDraft(activePeer.id).file = file;
    composer.elements.file.value = "";
    syncComposer();
  });
  $(".dm-remove-file").addEventListener("click", () => {
    if (activePeer) getDraft(activePeer.id).file = null;
    syncComposer();
    composer.elements.file.focus();
  });

  const startRoomPolling = () => {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!document.hidden && !dialog.hidden && activeTab === "chat" && activePeer) void loadRoomMessages();
    }, 8000);
  };

  const selectRoom = (peer) => {
    activePeer = peer;
    lastRoomMessages = null;
    roomRequest += 1;
    chatPane.classList.toggle("has-room", Boolean(peer));
    $(".dm-placeholder").hidden = Boolean(peer);
    $(".dm-room-view").hidden = !peer;
    for (const button of chatPane.querySelectorAll(".dm-directory-row")) {
      button.setAttribute("aria-current", String(button.dataset.peer === peer?.id));
    }
    dmStatus("");
    composer.elements.body.value = peer ? getDraft(peer.id).body : "";
    messagesBox.replaceChildren();
    syncComposer();
  };

  const openRoom = async (peer) => {
    if (activePeer?.id !== peer.id) {
      stopRecognition();
    }
    if (activePeer?.id !== peer.id) selectRoom(peer);
    $(".dm-peer-avatar").textContent = peer.initials || initials(peer.name);
    $(".dm-peer-name").textContent = peer.name || text("Потребител");
    $(".dm-peer-name").focus();
    setToolbarBadge(false);
    startRoomPolling();
    await loadRoomMessages();
  };

  const closeRoom = () => {
    stopRecognition();
    selectRoom(null);
    clearInterval(pollTimer);
    $(".dm-search").focus();
    void loadChatDirectory();
  };

  let activeCall = null;
  let callRec = null;
  let callAutoTts = false;

  const callStatus = (message) => $(".dm-call-status-text").textContent = message;
  const speakText = (phrase, language = globalThis.NovariumLocale?.browserLocale || uiLanguage()) => {
    if (!phrase || !globalThis.speechSynthesis) return;
    globalThis.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(phrase);
    utterance.lang = language;
    globalThis.speechSynthesis.speak(utterance);
  };

  const rtcRequest = async (id, { since, body } = {}) => {
    const query = since == null ? "" : `?since=${since}`;
    const response = await fetch(`/api/dm/rtc/${encodeURIComponent(id)}${query}`, {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const error = new Error(text("Връзката за обаждане е временно недостъпна."));
      error.status = response.status;
      throw error;
    }
    return response.json();
  };

  const sendSignal = (session, type, payload) => {
    const body = { type, payload, peer: session.peer.id, eventId: crypto.randomUUID() };
    const send = async () => {
      try {
        return await rtcRequest(session.id, { body });
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        return rtcRequest(session.id, { body });
      }
    };
    const request = session.outbound.then(send);
    session.outbound = request.catch(() => {});
    return request;
  };

  const stopRecognition = () => {
    if (!callRec) return;
    const { recognition, button } = callRec;
    callRec = null;
    button.setAttribute("aria-pressed", "false");
    try { recognition.abort(); } catch {}
  };

  const releaseCall = (session, notify) => {
    clearTimeout(session.poll);
    clearTimeout(session.timeout);
    session.pc?.close();
    session.stream?.getTracks().forEach((track) => track.stop());
    if (notify && session.hasRoom) void sendSignal(session, "hangup", {}).catch(() => {});
  };

  const closeCallOverlay = ({ notify = true, restoreFocus = true } = {}) => {
    const session = activeCall;
    activeCall = null;
    if (!session) {
      stopRecognition();
      return;
    }
    stopRecognition();
    releaseCall(session, notify && !session.finished);
    $(".dm-local-video").srcObject = null;
    $(".dm-local-video").hidden = true;
    $(".dm-remote-video").srcObject = null;
    $(".dm-call-overlay").hidden = true;
    if (restoreFocus) session.returnFocus?.focus();
  };

  const finishCall = (session, message, notify = true) => {
    if (activeCall !== session || session.finished) return;
    session.finished = true;
    stopRecognition();
    releaseCall(session, notify);
    $(".dm-call-state").hidden = false;
    $(".dm-local-video").hidden = true;
    $(".dm-remote-video").srcObject = null;
    $(".dm-local-video").srcObject = null;
    $(".dm-call-mic-btn").disabled = true;
    $(".dm-call-mute-btn").disabled = true;
    callStatus(message);
  };

  const appendCaption = (session, name, phrase) => {
    if (activeCall !== session || session.finished) return;
    const box = $(".dm-call-captions");
    box.append(element("div", "dm-caption", `${name}: ${phrase}`));
    while (box.childElementCount > 100) box.firstElementChild.remove();
    box.parentElement.scrollTop = box.parentElement.scrollHeight;
  };

  const receiveCaption = (session, phrase) => {
    session.captions = session.captions.then(async () => {
      const translated = await translateMessage(phrase);
      if (activeCall !== session || session.finished) return;
      appendCaption(session, session.peer.name, translated.translated);
      if (translated.unavailable) $(".dm-call-caption-status").textContent = text("Преводът временно е недостъпен. Показваме оригинала.");
      else $(".dm-call-caption-status").textContent = "";
      if (callAutoTts) speakText(translated.translated);
    }).catch(() => {});
  };

  const applyDescription = async (session, description) => {
    await session.pc.setRemoteDescription(description);
    for (const candidate of session.remoteIce.splice(0)) {
      await session.pc.addIceCandidate(candidate).catch(() => {});
    }
  };

  const pollCall = async (session) => {
    if (activeCall !== session || session.finished) return;
    try {
      const { events = [], ended } = await rtcRequest(session.id, { since: session.seq });
      if (activeCall !== session || session.finished) return;
      if (ended || events.some((event) => event.type === "hangup")) {
        const declined = events.some((event) => event.type === "hangup" && event.payload?.declined);
        finishCall(session, text(declined ? "Обаждането е отказано." : "Разговорът приключи."), false);
        return;
      }
      for (const { seq, type, payload } of events) {
        if (activeCall !== session || session.finished) return;
        if (type === "offer" && !session.isCaller && session.pc.signalingState === "stable" && !session.pc.remoteDescription) {
          await applyDescription(session, payload);
          await session.pc.setLocalDescription(await session.pc.createAnswer());
          await sendSignal(session, "answer", session.pc.localDescription.toJSON());
          session.canSendIce = true;
          for (const candidate of session.localIce.splice(0)) void sendIce(session, candidate);
        } else if (type === "answer" && session.isCaller && session.pc.signalingState === "have-local-offer") {
          await applyDescription(session, payload);
        } else if (type === "ice") {
          if (session.pc.remoteDescription) await session.pc.addIceCandidate(payload).catch(() => {});
          else session.remoteIce.push(payload);
        } else if (type === "caption" && typeof payload === "string") {
          receiveCaption(session, payload);
        }
        session.seq = seq;
      }
      session.pollErrors = 0;
    } catch (error) {
      session.pollErrors += 1;
      if (error.status === 404 || error.status === 410) {
        finishCall(session, text("Обаждането вече не е активно."), false);
      } else if (session.pollErrors >= 3) {
        finishCall(session, error.message);
      }
    }
    if (activeCall === session && !session.finished) {
      session.poll = setTimeout(() => void pollCall(session), 1100);
    }
  };

  const sendIce = async (session, candidate) => {
    try { await sendSignal(session, "ice", candidate); } catch {}
  };

  const openNativeCall = async (roomId, video, isCaller) => {
    if (!activePeer || (activeCall && !activeCall.finished)) return;
    closeCallOverlay({ restoreFocus: false });
    const session = {
      id: roomId, peer: activePeer, isCaller, hasRoom: !isCaller, seq: 0,
      returnFocus: document.activeElement, localIce: [], remoteIce: [],
      outbound: Promise.resolve(), captions: Promise.resolve(), pollErrors: 0,
    };
    activeCall = session;
    if (alertBanner.dataset.callRoom === roomId && !alertBanner.hidden) {
      stopRing();
      alertBanner.hidden = true;
    }
    callAutoTts = false;
    $(".dm-call-tts-btn").setAttribute("aria-pressed", "false");
    $(".dm-call-mute-btn").setAttribute("aria-pressed", "false");
    $(".dm-call-mute-btn").disabled = true;
    $(".dm-call-mic-btn").disabled = true;
    $(".dm-call-captions").replaceChildren();
    $(".dm-call-caption-status").textContent = "";
    $(".dm-call-title").textContent =
      `${text(video ? "Видео разговор с" : "Аудио разговор с")} ${session.peer.name || ""}`;
    $(".dm-call-avatar").textContent = session.peer.initials || initials(session.peer.name);
    $(".dm-call-state").hidden = false;
    $(".dm-call-overlay").hidden = false;
    $(".dm-call-close-btn").focus();
    callStatus(text("Подготовка на микрофона и камерата…"));
    session.timeout = setTimeout(() => finishCall(session, text("Няма връзка. Опитай да се обадиш отново.")), 60_000);

    try {
      if (!isCaller && roomId.startsWith("nv2_")) {
        const invitation = await rtcRequest(roomId, { since: 0 });
        if (invitation.ended || !invitation.events?.some((event) => event.type === "offer")) {
          finishCall(session, text("Обаждането вече не е активно."), false);
          return;
        }
      }
      if (activeCall !== session || session.finished) return;
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.RTCPeerConnection) {
        finishCall(session, text("Този браузър не поддържа обаждания."));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
      if (activeCall !== session || session.finished) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      session.stream = stream;
      $(".dm-call-mute-btn").disabled = false;
      if (video) {
        $(".dm-local-video").srcObject = stream;
        $(".dm-local-video").hidden = false;
      }
      const { iceServers } = await dmCall("/ice-servers");
      if (activeCall !== session || session.finished) return;
      const pc = new RTCPeerConnection({
        iceServers: Array.isArray(iceServers) && iceServers.length
          ? iceServers : [{ urls: "stun:stun.l.google.com:19302" }],
      });
      session.pc = pc;
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      pc.ontrack = ({ streams }) => {
        if (activeCall === session && !session.finished && streams[0]) $(".dm-remote-video").srcObject = streams[0];
      };
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate || activeCall !== session || session.finished) return;
        if (session.canSendIce) void sendIce(session, candidate.toJSON());
        else session.localIce.push(candidate.toJSON());
      };
      pc.onconnectionstatechange = () => {
        if (activeCall !== session || session.finished) return;
        if (pc.connectionState === "connected") {
          clearTimeout(session.timeout);
          $(".dm-call-mic-btn").disabled = false;
          $(".dm-call-state").hidden = video;
          callStatus(text("Свързано"));
        } else if (pc.connectionState === "disconnected") {
          $(".dm-call-state").hidden = false;
          callStatus(text("Възстановяване на връзката…"));
          clearTimeout(session.timeout);
          session.timeout = setTimeout(() => finishCall(session, text("Връзката прекъсна. Опитай отново.")), 12_000);
        } else if (pc.connectionState === "failed") {
          finishCall(session, text("Връзката прекъсна. Опитай отново."));
        }
      };

      if (isCaller) {
        await pc.setLocalDescription(await pc.createOffer());
        if (activeCall !== session || session.finished) return;
        session.hasRoom = true;
        await sendSignal(session, "offer", pc.localDescription.toJSON());
        if (activeCall !== session || session.finished) return;
        session.canSendIce = true;
        for (const candidate of session.localIce.splice(0)) void sendIce(session, candidate);
        const label = text(video ? "Видео разговор — Присъедини се" : "Аудио разговор — Присъедини се");
        await dmCall("", { to: session.peer.id, body: `${label} nvcall://${roomId}?video=${video ? "1" : "0"}` });
        if (activeCall !== session || session.finished) return;
        void loadRoomMessages({ scrollToEnd: true });
      }
      callStatus(text(isCaller ? "Звъни…" : "Свързване…"));
      void pollCall(session);
    } catch (error) {
      const message = error.name === "NotAllowedError"
        ? text("Разреши достъп до микрофона и камерата в браузъра.")
        : error.name === "NotFoundError"
          ? text("Няма намерен микрофон или камера.")
          : error.status === 404 || error.status === 410
            ? text("Обаждането вече не е активно.")
            : error.message || text("Неуспешно свързване.");
      finishCall(session, message);
    }
  };

  $(".dm-call-mute-btn").addEventListener("click", (event) => {
    const track = activeCall?.stream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    event.currentTarget.setAttribute("aria-pressed", String(!track.enabled));
    if (!track.enabled) stopRecognition();
  });
  $(".dm-call-close-btn").addEventListener("click", () => {
    closeCallOverlay({ notify: !activeCall?.finished });
  });
  $(".dm-call-tts-btn").addEventListener("click", (event) => {
    callAutoTts = !callAutoTts;
    event.currentTarget.setAttribute("aria-pressed", String(callAutoTts));
  });

  const startVoiceCaption = (session, button) => {
    if (callRec) {
      stopRecognition();
      return;
    }
    const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    const peer = activePeer;
    const showVoiceStatus = (message) => {
      if (session && activeCall === session) $(".dm-call-caption-status").textContent = message;
      else if (!session && activePeer === peer) dmStatus(message);
    };
    if (!Recognition || !peer) {
      showVoiceStatus(text("Браузърът не поддържа гласово разпознаване."));
      return;
    }
    if (session && !session.stream?.getAudioTracks().some((track) => track.enabled)) {
      showVoiceStatus(text("Включи микрофона, за да пуснеш субтитри."));
      return;
    }
    const recognition = new Recognition();
    recognition.lang = globalThis.NovariumLocale?.browserLocale || uiLanguage();
    recognition.continuous = Boolean(session);
    recognition.interimResults = false;
    recognition.onresult = async ({ results, resultIndex }) => {
      if (callRec?.recognition !== recognition || activePeer !== peer) return;
      const phrases = Array.from(results).slice(resultIndex).map((result) => result[0]?.transcript?.trim()).filter(Boolean);
      for (const phrase of phrases) {
        if (session?.id.startsWith("nv2_") && activeCall === session) {
          appendCaption(session, text("Аз"), phrase);
          void sendSignal(session, "caption", phrase).catch(() => showVoiceStatus(text("Субтитрите не можаха да се изпратят.")));
        }
        try {
          await dmCall("", { to: peer.id, body: phrase });
        } catch (error) {
          showVoiceStatus(error.message);
        }
      }
      if (activePeer === peer) void loadRoomMessages({ scrollToEnd: true });
    };
    recognition.onerror = () => showVoiceStatus(text("Гласовото разпознаване прекъсна. Провери достъпа до микрофона и опитай отново."));
    recognition.onend = () => {
      if (callRec?.recognition !== recognition) return;
      callRec = null;
      button.setAttribute("aria-pressed", "false");
    };
    try {
      recognition.start();
      callRec = { recognition, button };
      button.setAttribute("aria-pressed", "true");
      showVoiceStatus("");
    } catch {
      showVoiceStatus(text("Гласовото разпознаване не можа да стартира."));
    }
  };

  $(".dm-call-mic-btn").addEventListener("click", (event) => startVoiceCaption(activeCall, event.currentTarget));
  $(".dm-mic-btn").addEventListener("click", (event) => startVoiceCaption(null, event.currentTarget));

  const parseCallLink = (body) => {
    const match = String(body || "").match(/nvcall:\/\/([a-zA-Z0-9_-]{1,48})\?video=(0|1)/u);
    return match ? { roomId: match[1], video: match[2] === "1" } : null;
  };

  const startCall = (video) => {
    const id = `nv2_${crypto.randomUUID().replaceAll("-", "")}`;
    void openNativeCall(id, video, true);
  };

  $(".dm-voice-call-btn")?.addEventListener("click", () => void startCall(false));
  $(".dm-video-call-btn")?.addEventListener("click", () => void startCall(true));
  $(".dm-back-btn").addEventListener("click", closeRoom);
  const dmCall = async (path, body) => {
    const res = await fetch(`/api/dm${path}`, {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || text("Неуспешно зареждане."));
    return data;
  };

  let directoryRequest = 0;
  let directoryTimer;
  $(".dm-refresh-btn").addEventListener("click", () => {
    clearTimeout(directoryTimer);
    void loadChatDirectory();
    if (activePeer) void loadRoomMessages();
  });
  $(".dm-search").addEventListener("input", () => {
    directoryRequest += 1;
    clearTimeout(directoryTimer);
    directoryTimer = setTimeout(loadChatDirectory, 250);
  });

  const loadChatDirectory = async () => {
    const request = ++directoryRequest;
    const q = $(".dm-search").value.trim();
    const alert = $(".dm-directory-status");
    const [threadsResult, peopleResult] = await Promise.allSettled([
      dmCall(""),
      dmCall(`/people${q ? `?q=${encodeURIComponent(q)}` : ""}`),
    ]);
    if (request !== directoryRequest) return;

    const row = (peer, preview = "", timestamp = "") => {
      const btn = element("button", "dm-directory-row");
      btn.type = "button";
      btn.dataset.peer = peer.id;
      btn.setAttribute("aria-current", String(peer.id === activePeer?.id));
      const avatar = element("span", "community-avatar", peer.initials || initials(peer.name));
      avatar.setAttribute("aria-hidden", "true");
      const copy = element("span", "dm-directory-copy");
      copy.append(element("strong", "", peer.name || text("Потребител")));
      if (preview) copy.append(element("small", "", preview));
      btn.append(avatar, copy);
      if (timestamp) {
        const time = element("time", "", timeLabel(timestamp, { month: "short", day: "numeric" }));
        time.dateTime = timestamp;
        time.title = timeLabel(timestamp, { dateStyle: "medium", timeStyle: "short" });
        btn.append(time);
      }
      btn.addEventListener("click", () => void openRoom(peer));
      return btn;
    };

    const errors = [];
    const threadIds = new Set();
    if (threadsResult.status === "fulfilled") {
      const threads = threadsResult.value.threads || [];
      const needle = q.toLocaleLowerCase(uiLanguage());
      const rows = [];
      for (const t of threads) {
        threadIds.add(t.peer);
        const preview = parseCallLink(t.lastMessage) ? text("Покана за обаждане") : t.lastMessage;
        if (needle && ![t.peerName, preview].some((value) => (value || "").toLocaleLowerCase(uiLanguage()).includes(needle))) continue;
        rows.push(row({ id: t.peer, name: t.peerName, initials: t.peerInitials }, preview, t.lastAt));
      }
      $(".dm-threads").replaceChildren(...(rows.length ? rows : [
        element("p", "community-empty", text(q ? "Няма намерени разговори." : "Все още нямаш разговори.")),
      ]));
    } else {
      errors.push(threadsResult.reason.message);
    }
    if (peopleResult.status === "fulfilled") {
      const rows = (peopleResult.value.people || []).filter((person) => !threadIds.has(person.id)).map((person) => row(person));
      $(".dm-people").replaceChildren(...(rows.length ? rows : [
        element("p", "community-empty", text(q ? "Няма намерени хора." : "Тук ще се появят хора, с които можеш да започнеш разговор.")),
      ]));
    } else {
      errors.push(peopleResult.reason.message);
    }
    alert.textContent = [...new Set(errors)].join(" ");
  };

  const renderMessage = async (message) => {
    const { id, isMine, body, attachment, createdAt, reactions } = message;
    const wrap = element("div", isMine ? "dm-message is-mine" : "dm-message");
    wrap.dataset.messageId = id;
    const bubble = element("div", "dm-bubble");
    const callInfo = parseCallLink(body);
    if (callInfo) {
      const btn = element("button", "dm-call-link", text(callInfo.video
        ? "Видео разговор — Присъедини се" : "Аудио разговор — Присъедини се"));
      btn.type = "button";
      btn.addEventListener("click", () => void openNativeCall(callInfo.roomId, callInfo.video, false));
      bubble.append(btn);
    } else if (body) {
      const result = isMine ? { translated: body, sameLanguage: true } : await translateMessage(body);
      const displayed = result.translated || body;
      const content = element("div", "", displayed);
      const speak = element("button", "dm-speak");
      speak.type = "button";
      speak.innerHTML = icon("volume-high");
      speak.title = text("Чуй на глас");
      speak.setAttribute("aria-label", speak.title);
      speak.addEventListener("click", () => speakText(displayed));
      content.append(speak);
      if (!result.sameLanguage) content.append(element("small", "dm-original", `${text("Преведено")} · ${body}`));
      bubble.append(content);
    }
    if (attachment?.dataUrl) {
      if (String(attachment.mimeType || "").startsWith("image/")) {
        const img = element("img", "");
        img.src = attachment.dataUrl;
        img.alt = attachment.name || text("Снимка");
        bubble.append(img);
      } else {
        const link = element("a", "community-post-file", attachment.name || text("Файл"));
        link.href = attachment.dataUrl;
        link.download = attachment.name || "file";
        bubble.append(link);
      }
    }
    const foot = element("div", "dm-message-foot");
    const time = element("time", "", shortTime(createdAt));
    if (createdAt) time.dateTime = createdAt;
    foot.append(time);
    for (const emoji of ["❤️", "👍"]) {
      const count = Array.isArray(reactions?.[emoji]) ? reactions[emoji].length : 0;
      const btn = element("button", "", count ? `${emoji} ${count}` : emoji);
      btn.type = "button";
      btn.dataset.emoji = emoji;
      btn.setAttribute("aria-label", `${text("Реакция")} ${emoji}${count ? ` · ${count}` : ""}`);
      btn.addEventListener("click", async () => {
        const peer = activePeer;
        btn.disabled = true;
        try {
          await dmCall(`/${encodeURIComponent(id)}/react`, { emoji });
          if (activePeer === peer) await loadRoomMessages();
        } catch (err) {
          if (activePeer === peer) dmStatus(err.message);
        } finally {
          btn.disabled = false;
        }
      });
      foot.append(btn);
    }
    wrap.append(bubble, foot);
    return wrap;
  };

  const loadRoomMessages = async ({ scrollToEnd = false } = {}) => {
    const peer = activePeer;
    if (!peer) return;
    const request = ++roomRequest;
    if (!messagesBox.childElementCount) {
      messagesBox.append(element("p", "community-empty", text("Зареждане…")));
    }
    try {
      const { messages = [] } = await dmCall(`/${encodeURIComponent(peer.id)}`);
      if (request !== roomRequest) return;
      const previous = lastRoomMessages;
      const newest = messages.at(-1);
      const newIncoming = previous && newest && !newest.isMine && newest.id !== previous.lastId;
      const version = JSON.stringify(messages.map(({ id, reactions }) => [id, reactions]));
      const captionsBox = $(".dm-call-captions");
      const callVisible = !$(".dm-call-overlay").hidden;
      if (version === previous?.version && callVisible === previous.callVisible) {
        if (scrollToEnd) messagesBox.scrollTop = messagesBox.scrollHeight;
        return;
      }

      const rendered = version === previous?.version ? null : await Promise.all(messages.map(renderMessage));
      if (request !== roomRequest) return;
      lastRoomMessages = { version, lastId: newest?.id, callVisible };
      if (newIncoming) {
        const callInfo = parseCallLink(newest.body);
        if (callInfo && !callVisible) showCallBanner(callInfo, peer, newest.createdAt);
        else playPing();
        void loadChatDirectory();
      }
      if (rendered) {
        const previousTop = messagesBox.scrollTop;
        const nearEnd = messagesBox.scrollHeight - previousTop - messagesBox.clientHeight < 80;
        const focused = document.activeElement;
        const focusedMessage = focused?.closest("[data-message-id]")?.dataset.messageId;
        messagesBox.replaceChildren(...(rendered.length ? rendered : [
          element("p", "community-empty", `${text("Напиши първото съобщение до")} ${peer.name || text("Потребител")}`),
        ]));
        messagesBox.scrollTop = !previous || nearEnd || scrollToEnd ? messagesBox.scrollHeight : previousTop;
        if (focusedMessage && focused.dataset.emoji) {
          rendered.find((node) => node.dataset.messageId === focusedMessage)
            ?.querySelector(`[data-emoji="${focused.dataset.emoji}"]`)?.focus({ preventScroll: true });
        }
      }
      if (callVisible && activeCall && !activeCall.id.startsWith("nv2_")) {
        const recent = messages.filter((message) => message.body && !parseCallLink(message.body)).slice(-4);
        const lines = await Promise.all(recent.map(async (message) => {
          const result = message.isMine ? { translated: message.body } : await translateMessage(message.body);
          const name = message.isMine ? text("Аз") : peer.name;
          return element("div", "dm-caption", `${name}: ${result.translated || message.body}`);
        }));
        if (request !== roomRequest) return;
        captionsBox.replaceChildren(...lines);
        if (callAutoTts && newIncoming && recent.at(-1)?.id === newest.id) {
          const result = await translateMessage(newest.body);
          if (request === roomRequest) speakText(result.translated || newest.body);
        }
      }
    } catch (err) {
      if (request !== roomRequest) return;
      if (!lastRoomMessages) messagesBox.replaceChildren();
      dmStatus(err.message);
    }
  };

  composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    const peer = activePeer;
    if (!peer || pendingSends.has(peer.id)) return;
    const draft = getDraft(peer.id);
    const { body, file } = draft;
    if (!body.trim() && !file) return;
    pendingSends.add(peer.id);
    syncComposer();
    dmStatus(text("Изпращане…"));
    try {
      await dmCall("", { to: peer.id, body: body.trim(), attachment: file ? await prepareAttachment(file) : null });
      if (draft.body === body) draft.body = "";
      if (draft.file === file) draft.file = null;
      if (activePeer?.id === peer.id) {
        composer.elements.body.value = draft.body;
        dmStatus("");
        await loadRoomMessages({ scrollToEnd: true });
      }
      if (!dialog.hidden && activeTab === "chat") void loadChatDirectory();
    } catch (err) {
      if (activePeer?.id === peer.id) dmStatus(err.message);
    } finally {
      pendingSends.delete(peer.id);
      syncComposer();
    }
  });

  let returnFocus;
  const appShell = document.getElementById("appShell");
  const close = () => {
    clearInterval(pollTimer);
    closeCallOverlay();
    stopLiveMedia();
    dialog.hidden = true;
    if (appShell) appShell.inert = false;
    returnFocus?.focus();
  };
  $(".share-close").addEventListener("click", close);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) {
      if (!$(".dm-call-overlay").hidden) closeCallOverlay();
      else if (document.querySelector(".nv-social-share-bar")) {
        document.querySelector(".nv-ss-close")?.click();
      } else close();
    }
  });

  const openCommunity = async (initialTab = "feed") => {
    if (dialog.hidden) returnFocus = document.activeElement;
    dialog.hidden = false;
    if (appShell) appShell.inert = true;
    setTab(initialTab);
    $(".community-tab.is-active")?.focus();
  };

  document.addEventListener("novarium:community", () => void openCommunity("feed"));
  document.addEventListener("novarium:dm", () => void openCommunity("chat"));

  // Mount a 1-click "💬 Общност и чат" button directly in the top chat bar
  // right next to the Live Voice mic button so it is always visible.
  const mountToolbarButton = () => {
    const toolbar = document.querySelector("#chat-container .chat-toolbar, .chat-toolbar");
    if (!toolbar || toolbar.querySelector("#communityToolbarBtn")) return;
    const btn = document.createElement("button");
    btn.id = "communityToolbarBtn";
    btn.type = "button";
    btn.className = "community-toolbar-btn";
    btn.setAttribute("aria-label", text("Социална мрежа и чат с хора"));
    btn.title = text("Социална мрежа и чат с хора");
    btn.style.cssText =
      "display:inline-flex;align-items:center;justify-content:center;height:36px;min-width:36px;padding:0 10px;border-radius:999px;border:1px solid rgba(0,240,255,0.45);background:rgba(123,92,255,0.22);color:inherit;cursor:pointer;flex:0 0 auto;";
    btn.innerHTML = `<i class="fa-solid fa-users" aria-hidden="true"></i>`;
    btn.addEventListener("click", () => void openCommunity("chat"));
    const anchor =
      toolbar.querySelector("#liveVoiceMenuBtn") ||
      toolbar.querySelector("#chatOptions") ||
      toolbar.querySelector("#rightRailBtn");
    if (anchor) toolbar.insertBefore(btn, anchor);
    else toolbar.appendChild(btn);
  };
  // Background poller (every 8s) for incoming messages & incoming calls
  // even when the user is on the main AI chat screen.
  const alertBanner = document.createElement("div");
  alertBanner.className = "dm-incoming-banner";
  alertBanner.hidden = true;
  alertBanner.style.cssText =
    "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:300;max-width:92vw;width:360px;padding:12px 14px;border-radius:16px;background:rgba(15,17,52,0.98);border:1.5px solid #00f0ff;box-shadow:0 12px 36px rgba(0,0,0,0.65);color:#fff;display:flex;flex-direction:column;gap:8px;";
  document.body.appendChild(alertBanner);

  let ringInterval;
  let ringTimeout;
  let ringtoneContext;
  document.addEventListener("pointerdown", () => {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) return;
    try {
      ringtoneContext ||= new Context();
      if (ringtoneContext.state === "suspended") void ringtoneContext.resume().catch(() => {});
    } catch {}
  }, { passive: true });

  const stopRing = () => {
    clearInterval(ringInterval);
    clearTimeout(ringTimeout);
  };
  const playRingtone = () => {
    const tone = () => {
      if (ringtoneContext?.state !== "running") return;
      const ctx = ringtoneContext;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.46);
    };
    stopRing();
    tone();
    ringInterval = setInterval(tone, 1400);
    ringTimeout = setTimeout(stopRing, 18_000);
  };

  const setToolbarBadge = (show) => {
    const btn = document.getElementById("communityToolbarBtn");
    if (!btn) return;
    btn.style.position = "relative";
    let dot = btn.querySelector(".dm-unread-dot");
    if (show && !dot) {
      dot = document.createElement("span");
      dot.className = "dm-unread-dot";
      dot.style.cssText =
        "position:absolute;top:2px;right:2px;width:10px;height:10px;border-radius:50%;background:#ef4444;box-shadow:0 0 8px #ef4444;";
      btn.appendChild(dot);
    } else if (!show && dot) {
      dot.remove();
    }
  };

  const seenCalls = new Set();
  const showCallBanner = (callInfo, peer, timestamp) => {
    if (!(Date.now() - Date.parse(timestamp) <= 60_000) || seenCalls.has(callInfo.roomId) ||
        (activeCall && !activeCall.finished)) return;
    if (seenCalls.size >= 200) seenCalls.clear();
    seenCalls.add(callInfo.roomId);
    alertBanner.dataset.callRoom = callInfo.roomId;
    playRingtone();
    alertBanner.innerHTML = `
      <strong class="dm-banner-title"></strong>
      <div class="dm-banner-actions">
        <button type="button" class="dm-accept-call primary">${text("Приеми")}</button>
        <button type="button" class="dm-decline-call">${text("Откажи")}</button>
      </div>`;
    alertBanner.querySelector(".dm-banner-title").textContent =
      `${text(callInfo.video ? "Входящо видеообаждане от" : "Входящо обаждане от")} ${peer.name || text("Потребител")}`;
    alertBanner.hidden = false;
    const acceptButton = alertBanner.querySelector(".dm-accept-call");
    setTimeout(() => {
      if (alertBanner.contains(acceptButton)) alertBanner.hidden = true;
    }, Math.max(0, 60_000 - (Date.now() - Date.parse(timestamp))));
    acceptButton.addEventListener("click", async () => {
      stopRing();
      alertBanner.hidden = true;
      await openCommunity("chat");
      void openRoom(peer);
      void openNativeCall(callInfo.roomId, callInfo.video, false);
    });
    alertBanner.querySelector(".dm-decline-call").addEventListener("click", () => {
      stopRing();
      alertBanner.hidden = true;
      void rtcRequest(callInfo.roomId, { body: { type: "hangup", payload: { declined: true } } }).catch(() => {});
    });
  };

  const seenLastAt = new Map();
  let bgInitialized = false;
  let incomingPending = false;
  const checkIncoming = async () => {
    if (incomingPending || appShell?.hidden) return;
    incomingPending = true;
    try {
      const { threads = [] } = await dmCall("");
      for (const t of threads) {
        const prev = seenLastAt.get(t.peer);
        seenLastAt.set(t.peer, t.lastAt);
        if (!t.lastAt || t.lastAt === prev || t.fromMe) continue;
        const peer = { id: t.peer, name: t.peerName, initials: t.peerInitials };
        const incomingCall = parseCallLink(t.lastMessage);
        if (incomingCall) {
          showCallBanner(incomingCall, peer, t.lastAt);
        } else if (bgInitialized && (dialog.hidden || activeTab !== "chat" || activePeer?.id !== t.peer) && (alertBanner.hidden || !alertBanner.querySelector(".dm-accept-call"))) {
          delete alertBanner.dataset.callRoom;
          setToolbarBadge(true);
          playPing();
          alertBanner.innerHTML = `
            <strong class="dm-banner-title"></strong>
            <div class="dm-banner-preview"></div>
            <div class="dm-banner-actions">
              <button type="button" class="dm-open-msg primary">${text("Отвори чата")}</button>
              <button type="button" class="dm-dismiss-msg">${text("Затвори")}</button>
            </div>`;
          alertBanner.querySelector(".dm-banner-title").textContent =
            `${text("Ново съобщение от")} ${peer.name || text("Потребител")}`;
          alertBanner.querySelector(".dm-banner-preview").textContent = t.lastMessage || "";
          alertBanner.hidden = false;
          alertBanner.querySelector(".dm-open-msg").addEventListener("click", async () => {
            alertBanner.hidden = true;
            await openCommunity("chat");
            void openRoom(peer);
          });
          alertBanner.querySelector(".dm-dismiss-msg").addEventListener("click", () => {
            alertBanner.hidden = true;
          });
        }
      }
      bgInitialized = true;
    } catch {} finally {
      incomingPending = false;
    }
  };
  document.addEventListener("novarium:signed-in", () => void checkIncoming());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void checkIncoming();
  });
  setInterval(() => void checkIncoming(), 7000);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountToolbarButton);
  } else {
    mountToolbarButton();
  }
})();
