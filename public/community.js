(() => {
  // Full-screen "Общност & Чат" app:
  // Tab 1: Социална мрежа (feed, topic filters, likes, comments, moderation)
  // Tab 2: Чат с хора (real Messenger-style chat with people directory — NO email typing —
  //        bubbles, images/files, emoji reactions, and auto-refresh).
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "share-dialog community-dialog community-fullscreen";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.style.cssText = "padding:0;align-items:stretch;justify-content:stretch;";
  dialog.innerHTML = `
    <div class="share-card community-shell" style="width:100vw;max-width:none;height:100dvh;max-height:100dvh;border-radius:0;display:flex;flex-direction:column;padding:0;overflow:hidden;background:#0a0b24;color:#eef2ff;">
      <header class="community-topbar" style="display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid rgba(123,92,255,0.32);background:rgba(15,17,52,0.96);flex:0 0 auto;">
        <button type="button" class="community-tab is-active" data-tab="feed" style="padding:7px 11px;border-radius:999px;border:1px solid rgba(0,240,255,0.5);background:rgba(123,92,255,0.3);color:#fff;font-weight:700;font-size:0.84rem;cursor:pointer;">🌐 ${text("Мрежа")}</button>
        <button type="button" class="community-tab" data-tab="chat" style="padding:7px 11px;border-radius:999px;border:1px solid rgba(123,92,255,0.35);background:transparent;color:#cbd5e1;font-weight:700;font-size:0.84rem;cursor:pointer;">💬 ${text("Чат")}</button>
        <button type="button" class="community-tab" data-tab="media" style="padding:7px 10px;border-radius:999px;border:1px solid rgba(123,92,255,0.35);background:transparent;color:#cbd5e1;font-weight:700;font-size:0.82rem;cursor:pointer;">📺 ${text("Медия")}</button>
        <button type="button" class="community-tab" data-tab="market" style="padding:7px 9px;border-radius:999px;border:1px solid rgba(123,92,255,0.35);background:transparent;color:#cbd5e1;font-weight:700;font-size:0.8rem;cursor:pointer;">🛒 ${text("Пазар")}</button>
        <button type="button" class="community-tab" data-tab="services" style="padding:7px 9px;border-radius:999px;border:1px solid rgba(123,92,255,0.35);background:transparent;color:#cbd5e1;font-weight:700;font-size:0.8rem;cursor:pointer;">🛠️ ${text("Услуги")}</button>
        <button type="button" class="share-close" aria-label="${text("Затвори")}" style="margin-left:auto;width:36px;height:36px;border-radius:50%;border:1px solid rgba(123,92,255,0.4);background:transparent;color:#fff;font-size:1.1rem;cursor:pointer;">✕</button>
      </header>

      <section class="community-pane" data-pane="feed" style="flex:1 1 auto;overflow-y:auto;padding:14px;max-width:760px;width:100%;margin:0 auto;">
        <p class="share-note" style="margin:0 0 10px;opacity:0.85;font-size:0.88rem;"></p>
        <form class="community-form" style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:14px;background:rgba(17,18,58,0.85);border:1px solid rgba(123,92,255,0.32);margin-bottom:12px;">
          <textarea name="body" rows="2" maxlength="1200" placeholder="${text("Напиши нещо и сподели…")}"></textarea>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <select name="category" class="avatar-role-select" style="flex:1 1 130px;"></select>
            <label title="${text("Прикачи снимка или файл")}" style="padding:8px 12px;border-radius:999px;border:1px solid rgba(0,240,255,0.45);background:rgba(123,92,255,0.2);cursor:pointer;font-size:0.85rem;">
              📎 ${text("Снимка / Файл")}
              <input name="file" type="file" accept="image/*,application/pdf,text/plain,text/csv" hidden />
            </label>
            <button type="submit" class="primary" style="flex:1 1 130px;"></button>
          </div>
          <small class="community-file-name" style="opacity:0.8;"></small>
        </form>
        <p class="share-status" role="status" style="min-height:1.2em;font-size:0.88rem;color:#00f0ff;"></p>
        <div class="community-filters" style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px;"></div>
        <ul class="community-list" style="list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:10px;"></ul>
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
        <details style="margin-bottom:10px;padding:10px;border-radius:12px;border:1px solid rgba(0,240,255,0.3);background:rgba(17,18,58,0.82);">
          <summary style="cursor:pointer;font-size:0.88rem;font-weight:700;">📡 ${text("Световни и БГ ТВ канали и Радиа на живо")}</summary>
          <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:0.8rem;color:#00f0ff;font-weight:700;">🌍 ${text("Световни безплатни ТВ канали и пакети")}</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <a target="_blank" rel="noopener" href="https://www.youtube.com/live" class="avatar-role-chip is-active" style="text-decoration:none;">YouTube Live (Google)</a>
              <a target="_blank" rel="noopener" href="https://watch.plex.tv/live-tv" class="avatar-role-chip" style="text-decoration:none;">Plex Live TV (300+)</a>
              <a target="_blank" rel="noopener" href="https://pluto.tv/" class="avatar-role-chip" style="text-decoration:none;">Pluto TV</a>
              <a target="_blank" rel="noopener" href="https://plus.nasa.gov/scheduled-video/nasa-live/" class="avatar-role-chip" style="text-decoration:none;">NASA TV</a>
              <a target="_blank" rel="noopener" href="https://www.euronews.com/live" class="avatar-role-chip" style="text-decoration:none;">Euronews</a>
              <a target="_blank" rel="noopener" href="https://www.dw.com/en/live-tv/channel-english" class="avatar-role-chip" style="text-decoration:none;">DW News</a>
              <a target="_blank" rel="noopener" href="https://www.france24.com/en/live" class="avatar-role-chip" style="text-decoration:none;">France 24</a>
              <a target="_blank" rel="noopener" href="https://news.sky.com/watch-live" class="avatar-role-chip" style="text-decoration:none;">Sky News</a>
              <a target="_blank" rel="noopener" href="https://www.aljazeera.com/live" class="avatar-role-chip" style="text-decoration:none;">Al Jazeera</a>
              <a target="_blank" rel="noopener" href="https://www.bloomberg.com/live" class="avatar-role-chip" style="text-decoration:none;">Bloomberg TV</a>
            </div>
            <div style="font-size:0.8rem;color:#00f0ff;font-weight:700;margin-top:4px;">🌐 ${text("Световни радиа (хиляди станции)")}</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <a target="_blank" rel="noopener" href="https://radio.garden/" class="avatar-role-chip is-active" style="text-decoration:none;">Radio Garden 🌍</a>
              <a target="_blank" rel="noopener" href="https://tunein.com/radio/home/" class="avatar-role-chip" style="text-decoration:none;">TuneIn Radio</a>
            </div>
            <div style="font-size:0.8rem;color:#00f0ff;font-weight:700;margin-top:4px;">📺 ${text("Български ТВ на живо (официални)")}</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <a target="_blank" rel="noopener" href="https://tv.bnt.bg/bnt1" class="avatar-role-chip" style="text-decoration:none;">БНТ 1</a>
              <a target="_blank" rel="noopener" href="https://nova.bg/live" class="avatar-role-chip" style="text-decoration:none;">NOVA На живо</a>
              <a target="_blank" rel="noopener" href="https://btvplus.bg/live/" class="avatar-role-chip" style="text-decoration:none;">bTV На живо</a>
              <a target="_blank" rel="noopener" href="https://www.bgonair.bg/tvonline" class="avatar-role-chip" style="text-decoration:none;">Bulgaria ON AIR</a>
              <a target="_blank" rel="noopener" href="https://euronewsbulgaria.com/live" class="avatar-role-chip" style="text-decoration:none;">Euronews BG</a>
            </div>
            <div style="font-size:0.8rem;color:#00f0ff;font-weight:700;margin-top:4px;">📻 ${text("Радиа на живо (официални)")}</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <a target="_blank" rel="noopener" href="https://player.bnr.bg/" class="avatar-role-chip" style="text-decoration:none;">БНР Хоризонт</a>
              <a target="_blank" rel="noopener" href="https://darikradio.bg/listen" class="avatar-role-chip" style="text-decoration:none;">Дарик Радио</a>
              <a target="_blank" rel="noopener" href="https://www.bgradio.bg/player" class="avatar-role-chip" style="text-decoration:none;">БГ Радио</a>
              <a target="_blank" rel="noopener" href="https://www.radioenergy.bg/player" class="avatar-role-chip" style="text-decoration:none;">Радио Energy</a>
              <a target="_blank" rel="noopener" href="https://www.radio1.bg/player" class="avatar-role-chip" style="text-decoration:none;">Радио 1</a>
            </div>
          </div>
        </details>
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

      <section class="community-pane" data-pane="chat" hidden style="flex:1 1 auto;display:flex;flex-direction:column;overflow:hidden;max-width:860px;width:100%;margin:0 auto;">
        <div class="dm-list-view" style="flex:1 1 auto;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;gap:8px;align-items:center;">
            <input type="search" class="dm-search" placeholder="🔍 ${text("Търси човек по име…")}" style="flex:1 1 auto;padding:10px 12px;border-radius:12px;border:1px solid rgba(123,92,255,0.4);background:#11123a;color:#fff;" />
            <button type="button" class="dm-refresh-btn" style="padding:10px 12px;border-radius:12px;border:1px solid rgba(0,240,255,0.4);background:rgba(123,92,255,0.2);color:#fff;cursor:pointer;">🔄</button>
          </div>
          <div>
            <h3 style="margin:0 0 8px;font-size:0.85rem;text-transform:uppercase;letter-spacing:0.05em;color:#00f0ff;">${text("Активни разговори")}</h3>
            <div class="dm-threads" style="display:flex;flex-direction:column;gap:6px;"></div>
          </div>
          <div>
            <h3 style="margin:0 0 8px;font-size:0.85rem;text-transform:uppercase;letter-spacing:0.05em;color:#00f0ff;">${text("Хора в NovariumAI (1 клик за чат)")}</h3>
            <div class="dm-people" style="display:flex;flex-direction:column;gap:6px;"></div>
          </div>
        </div>

        <div class="dm-room-view" hidden style="flex:1 1 auto;display:flex;flex-direction:column;overflow:hidden;">
          <div class="dm-room-head" style="display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid rgba(123,92,255,0.28);background:rgba(17,18,58,0.9);">
            <button type="button" class="dm-back-btn" style="padding:6px 10px;border-radius:10px;border:1px solid rgba(123,92,255,0.4);background:transparent;color:#fff;cursor:pointer;">← ${text("Назад")}</button>
            <div class="dm-peer-avatar" style="width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#7b5cff,#00f0ff);color:#05060f;font-weight:800;font-size:0.82rem;flex:0 0 34px;"></div>
            <strong class="dm-peer-name" style="font-size:0.95rem;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></strong>
            <button type="button" class="dm-voice-call-btn" title="${text("Гласово обаждане")}" aria-label="${text("Гласово обаждане")}" style="width:36px;height:36px;border-radius:50%;border:1px solid rgba(0,240,255,0.45);background:rgba(123,92,255,0.22);color:#fff;cursor:pointer;">📞</button>
            <button type="button" class="dm-video-call-btn" title="${text("Видео разговор")}" aria-label="${text("Видео разговор")}" style="width:36px;height:36px;border-radius:50%;border:1px solid rgba(0,240,255,0.45);background:rgba(123,92,255,0.22);color:#fff;cursor:pointer;">📹</button>
          </div>
          <div class="dm-messages" style="flex:1 1 auto;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px;"></div>
          <p class="dm-status" role="status" style="margin:0;padding:0 14px;font-size:0.82rem;color:#00f0ff;"></p>
          <form class="dm-composer" style="display:flex;align-items:center;gap:6px;padding:10px 12px;border-top:1px solid rgba(123,92,255,0.3);background:rgba(15,17,52,0.98);">
            <label title="${text("Прикачи снимка или файл")}" style="width:38px;height:38px;border-radius:50%;display:grid;place-items:center;border:1px solid rgba(0,240,255,0.4);background:rgba(123,92,255,0.2);cursor:pointer;flex:0 0 38px;">
              📎
              <input name="file" type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,text/csv" hidden />
            </label>
            <button type="button" class="dm-mic-btn" title="${text("Говори на твоя език (превежда се автоматично)")}" aria-label="${text("Гласово съобщение с превод")}" style="width:38px;height:38px;border-radius:50%;border:1px solid rgba(0,240,255,0.4);background:rgba(123,92,255,0.2);color:#fff;cursor:pointer;flex:0 0 38px;">🎙️</button>
            <input name="body" type="text" maxlength="1000" placeholder="${text("Напиши съобщение…")}" style="flex:1 1 auto;padding:10px 12px;border-radius:999px;border:1px solid rgba(123,92,255,0.45);background:#11123a;color:#fff;min-width:0;" />
            <button type="submit" class="primary" style="width:40px;height:40px;border-radius:50%;padding:0;flex:0 0 40px;">➤</button>
          </form>
        </div>

        <div class="dm-call-overlay" hidden style="position:fixed;inset:0;z-index:260;background:#05060f;display:flex;flex-direction:column;">
          <div style="display:flex;align-items:center;gap:6px;padding:8px 12px;background:#0f1134;border-bottom:1px solid rgba(0,240,255,0.35);flex-wrap:wrap;">
            <strong class="dm-call-title" style="flex:1 1 auto;font-size:0.92rem;">📹 ${text("NovariumAI Разговор")}</strong>
            <button type="button" class="dm-call-mute-btn" style="padding:6px 10px;border-radius:999px;border:1px solid rgba(123,92,255,0.45);background:rgba(123,92,255,0.2);color:#fff;font-size:0.82rem;cursor:pointer;">🎤</button>
            <button type="button" class="dm-call-mic-btn" style="padding:6px 10px;border-radius:999px;border:1px solid rgba(0,240,255,0.5);background:rgba(123,92,255,0.3);color:#fff;font-size:0.82rem;cursor:pointer;">🎙️ ${text("Превеждай")}</button>
            <button type="button" class="dm-call-tts-btn" style="padding:6px 10px;border-radius:999px;border:1px solid rgba(123,92,255,0.4);background:transparent;color:#fff;font-size:0.82rem;cursor:pointer;">🔊 ${text("Озвучи")}</button>
            <button type="button" class="dm-call-close-btn" style="padding:6px 10px;border-radius:999px;border:1px solid #ef4444;background:#b91c1c;color:#fff;font-size:0.82rem;cursor:pointer;">✕ ${text("Край")}</button>
          </div>
          <div class="dm-call-stage" style="position:relative;flex:1 1 66%;background:radial-gradient(circle at 50% 40%, #15174a, #05060f);display:flex;align-items:center;justify-content:center;overflow:hidden;">
            <video class="dm-remote-video" autoplay playsinline style="width:100%;height:100%;object-fit:cover;"></video>
            <div class="dm-call-state" style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;pointer-events:none;">
              <div class="dm-call-avatar" style="width:92px;height:92px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#7b5cff,#00f0ff);color:#05060f;font-size:2rem;font-weight:800;box-shadow:0 0 32px rgba(0,240,255,0.45);"></div>
              <div class="dm-call-status-text" style="font-size:0.95rem;color:#e2e8f0;background:rgba(5,6,15,0.65);padding:6px 14px;border-radius:999px;"></div>
            </div>
            <video class="dm-local-video" autoplay playsinline muted style="position:absolute;right:12px;bottom:12px;width:104px;height:142px;object-fit:cover;border-radius:12px;border:1.5px solid rgba(0,240,255,0.6);background:#000;display:none;"></video>
          </div>
          <div class="dm-call-subtitles" style="flex:0 0 30%;overflow-y:auto;padding:10px 14px;background:rgba(10,11,36,0.96);border-top:1px solid rgba(0,240,255,0.35);display:flex;flex-direction:column;gap:6px;font-size:0.95rem;">
            <div style="font-size:0.78rem;color:#00f0ff;font-weight:700;">🌐 ${text("Живи преведени субтитри (под разговора)")}</div>
            <div class="dm-call-captions" style="display:flex;flex-direction:column;gap:4px;"></div>
          </div>
        </div>
      </section>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);

  $(".share-note").textContent = text(
    "Споделяй мисли, снимки, файлове и каузи с хората в NovariumAI. Имейлите никога не се показват.",
  );
  $('.community-form button[type="submit"]').textContent = text("Сподели");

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
    const targetLang = globalThis.NovariumLocale?.current?.() || "bg";
    const key = `${targetLang}::${raw}`;
    if (translationCache.has(key)) return translationCache.get(key);
    try {
      const res = await fetch("/api/dm/translate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: raw, targetLang }),
      });
      if (!res.ok) return { translated: raw, sameLanguage: true };
      const data = await res.json().catch(() => ({ translated: raw, sameLanguage: true }));
      translationCache.set(key, data);
      return data;
    } catch {
      return { translated: raw, sameLanguage: true };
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
    status(text("Зареждане…"));
    try {
      renderFeed(await call("GET"));
      status("");
    } catch (err) {
      status(err.message);
    }
  };

  const setTab = (tab) => {
    activeTab = tab;
    dialog.querySelectorAll(".community-tab").forEach((btn) => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", on);
      btn.style.background = on ? "rgba(123,92,255,0.35)" : "transparent";
      btn.style.borderColor = on ? "rgba(0,240,255,0.6)" : "rgba(123,92,255,0.35)";
      btn.style.color = on ? "#fff" : "#cbd5e1";
    });
    dialog.querySelectorAll(".community-pane").forEach((pane) => {
      pane.hidden = pane.dataset.pane !== tab;
      if (pane.dataset.pane === "chat") pane.style.display = tab === "chat" ? "flex" : "none";
    });
    if (tab === "chat") void loadChatDirectory();
    if (tab === "feed") void loadFeed();
    if (tab === "media") void loadMedia();
    if (tab === "market") void loadMarket();
    if (tab === "services") void loadServices();
  };

  const servicesStatus = (msg) => {
    const el = $(".services-status");
    if (el) el.textContent = msg || "";
  };

  const renderServices = (data = lastMarketData) => {
    lastMarketData = data;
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

  $(".services-search")?.addEventListener("input", () => renderServices(lastMarketData));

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

  const renderFeed = (data = lastFeedData) => {
    lastFeedData = data;
    const { posts = [], categories = [] } = data;
    const select = $('.community-form select[name="category"]');
    if (!select.options.length && categories.length) {
      for (const cat of categories) {
        const opt = document.createElement("option");
        opt.value = cat.id;
        opt.textContent = text(cat.label);
        select.appendChild(opt);
      }
    }
    const filterBar = $(".community-filters");
    if (filterBar && categories.length) {
      const chips = [{ id: "", label: text("Всички") }, ...categories.map((c) => ({ id: c.id, label: text(c.label) }))];
      filterBar.replaceChildren(
        ...chips.map((c) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `avatar-role-chip${activeCategory === c.id ? " is-active" : ""}`;
          btn.textContent = c.label;
          btn.addEventListener("click", () => {
            activeCategory = c.id;
            renderFeed(lastFeedData);
          });
          return btn;
        }),
      );
    }
    const visiblePosts = activeCategory ? posts.filter((p) => p.category === activeCategory) : posts;
    const catMap = new Map(categories.map((c) => [c.id, text(c.label)]));
    const list = $(".community-list");
    if (!visiblePosts.length) {
      const empty = document.createElement("li");
      empty.textContent = text("Все още няма публикации в тази тема. Бъди първият, който споделя!");
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(
      ...visiblePosts.map((post) => {
        const li = document.createElement("li");
        li.style.cssText =
          "padding:12px;border-radius:14px;background:rgba(17,18,58,0.88);border:1px solid rgba(123,92,255,0.3);display:flex;flex-direction:column;gap:6px;";
        const meta = document.createElement("div");
        meta.style.cssText = "font-size:0.8rem;opacity:0.8;";
        meta.textContent = `${catMap.get(post.category) || post.category} · ${post.author}`;
        const title = document.createElement("strong");
        title.textContent = post.title || "";
        const body = document.createElement("p");
        body.style.margin = "0";
        body.textContent = post.body || "";
        li.append(meta);
        if (post.title) li.appendChild(title);
        if (post.body) li.appendChild(body);
        if (post.attachment?.dataUrl) {
          if (String(post.attachment.mimeType || "").startsWith("image/")) {
            const img = document.createElement("img");
            img.src = post.attachment.dataUrl;
            img.alt = post.attachment.name || "Снимка";
            img.style.cssText = "max-width:100%;max-height:280px;border-radius:10px;margin-top:4px;display:block;";
            li.appendChild(img);
          } else {
            const link = document.createElement("a");
            link.href = post.attachment.dataUrl;
            link.download = post.attachment.name || "file";
            link.textContent = `📎 ${post.attachment.name || "Изтегли файл"}`;
            link.style.cssText = "color:#00f0ff;text-decoration:underline;font-size:0.88rem;";
            li.appendChild(link);
          }
        }
        const actions = document.createElement("div");
        actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;";
        const likeBtn = document.createElement("button");
        likeBtn.type = "button";
        likeBtn.textContent = `${post.liked ? "❤️" : "🤍"} ${post.likesCount || 0}`;
        likeBtn.addEventListener("click", async () => {
          try {
            renderFeed(await call("POST", `/${encodeURIComponent(post.id)}/like`));
          } catch (err) {
            status(err.message);
          }
        });
        const sharePostBtn = document.createElement("button");
        sharePostBtn.type = "button";
        sharePostBtn.textContent = `📣 ${text("Сподели")}`;
        sharePostBtn.addEventListener("click", () =>
          void shareToSocials({
            title: post.title || "NovariumAI",
            body: post.body || "",
            url: "https://novariumai.com/",
          }),
        );
        actions.append(likeBtn, sharePostBtn);
        if (post.canDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.textContent = text("Изтрий");
          delBtn.addEventListener("click", async () => {
            try {
              renderFeed(await call("DELETE", `/${encodeURIComponent(post.id)}`));
            } catch (err) {
              status(err.message);
            }
          });
          actions.appendChild(delBtn);
        }
        li.append(actions);
        return li;
      }),
    );
  };

  $('.community-form input[name="file"]')?.addEventListener("change", (e) => {
    const f = e.currentTarget.files?.[0];
    $(".community-file-name").textContent = f ? `📎 ${f.name}` : "";
  });

  $(".community-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    status(text("Споделяне…"));
    try {
      const file = form.elements.file?.files?.[0] || null;
      const attachment = file ? await prepareAttachment(file) : null;
      const data = await call("POST", "", {
        category: form.elements.category.value,
        body: form.elements.body.value,
        attachment,
      });
      form.elements.body.value = "";
      if (form.elements.file) form.elements.file.value = "";
      $(".community-file-name").textContent = "";
      status(text("✓ Публикувано."));
      renderFeed(data);
    } catch (err) {
      status(err.message);
    }
  });

  // ── Messenger (Chat with People) ──
  const openRoom = async (peer) => {
    activePeer = peer;
    $(".dm-list-view").hidden = true;
    $(".dm-room-view").hidden = false;
    $(".dm-peer-avatar").textContent = peer.initials || "П";
    $(".dm-peer-name").textContent = peer.name || text("Потребител");
    dmStatus("");
    await loadRoomMessages();
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!document.hidden && !dialog.hidden && activeTab === "chat" && activePeer) void loadRoomMessages();
    }, 8000);
  };

  const closeRoom = () => {
    activePeer = null;
    clearInterval(pollTimer);
    $(".dm-room-view").hidden = true;
    $(".dm-list-view").hidden = false;
    void loadChatDirectory();
  };

  let lastMsgCount = 0;
  let callAutoTts = false;
  let callRec = null;
  let rtcPc = null;
  let rtcStream = null;
  let rtcPoll = null;
  let rtcRoomId = "";
  let rtcSeq = 0;

  const speakText = (phrase) => {
    try {
      if (!phrase || !globalThis.speechSynthesis) return;
      globalThis.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(phrase);
      u.lang = globalThis.NovariumLocale?.current?.() || "bg-BG";
      globalThis.speechSynthesis.speak(u);
    } catch {}
  };

  const postRtc = (roomId, type, payload) =>
    fetch(`/api/dm/rtc/${encodeURIComponent(roomId)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, payload }),
    }).catch(() => {});

  const closeCallOverlay = () => {
    const overlay = $(".dm-call-overlay");
    if (rtcRoomId) void postRtc(rtcRoomId, "hangup", {});
    clearInterval(rtcPoll);
    rtcPoll = null;
    rtcRoomId = "";
    rtcSeq = 0;
    try { callRec?.stop(); } catch {}
    callRec = null;
    try { rtcPc?.close(); } catch {}
    rtcPc = null;
    try { rtcStream?.getTracks()?.forEach((t) => t.stop()); } catch {}
    rtcStream = null;
    const remoteVid = $(".dm-remote-video");
    const localVid = $(".dm-local-video");
    if (remoteVid) remoteVid.srcObject = null;
    if (localVid) {
      localVid.srcObject = null;
      localVid.style.display = "none";
    }
    if (overlay) overlay.hidden = true;
  };

  const openNativeCall = async (roomId, video, isCaller) => {
    const overlay = $(".dm-call-overlay");
    if (!overlay) return;
    closeCallOverlay();
    rtcRoomId = roomId;
    rtcSeq = 0;
    $(".dm-call-title").textContent = video
      ? `📹 ${text("Видео разговор с")} ${activePeer?.name || ""}`
      : `📞 ${text("Аудио разговор с")} ${activePeer?.name || ""}`;
    $(".dm-call-avatar").textContent = activePeer?.initials || "AI";
    $(".dm-call-status-text").textContent = isCaller ? text("Звъни…") : text("Свързване…");
    $(".dm-call-state").style.display = "flex";
    overlay.hidden = false;

    try {
      rtcStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: Boolean(video) });
      const localVid = $(".dm-local-video");
      if (video && localVid) {
        localVid.srcObject = rtcStream;
        localVid.style.display = "block";
      }
      let iceServers = [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ];
      try {
        const iceRes = await fetch("/api/dm/ice-servers", { credentials: "same-origin" });
        if (iceRes.ok) {
          const iceData = await iceRes.json().catch(() => ({}));
          if (Array.isArray(iceData.iceServers) && iceData.iceServers.length) {
            iceServers = iceData.iceServers;
          }
        }
      } catch {}
      rtcPc = new RTCPeerConnection({ iceServers });
      for (const track of rtcStream.getTracks()) rtcPc.addTrack(track, rtcStream);
      rtcPc.ontrack = (ev) => {
        const remoteVid = $(".dm-remote-video");
        if (remoteVid && ev.streams[0]) {
          remoteVid.srcObject = ev.streams[0];
          $(".dm-call-status-text").textContent = text("Свързано ✓");
          if (video) $(".dm-call-state").style.display = "none";
        }
      };
      rtcPc.onicecandidate = (ev) => {
        if (ev.candidate && rtcRoomId) void postRtc(rtcRoomId, "ice", ev.candidate);
      };
      if (isCaller) {
        const offer = await rtcPc.createOffer();
        await rtcPc.setLocalDescription(offer);
        await postRtc(roomId, "offer", offer);
      }
      rtcPoll = setInterval(async () => {
        if (!rtcRoomId || !rtcPc) return;
        try {
          const res = await fetch(`/api/dm/rtc/${encodeURIComponent(rtcRoomId)}?since=${rtcSeq}`, {
            credentials: "same-origin",
          });
          if (!res.ok) return;
          const { events = [] } = await res.json().catch(() => ({}));
          for (const ev of events) {
            rtcSeq = Math.max(rtcSeq, ev.seq || 0);
            if (ev.type === "offer" && !isCaller && rtcPc.signalingState === "stable") {
              await rtcPc.setRemoteDescription(new RTCSessionDescription(ev.payload));
              const answer = await rtcPc.createAnswer();
              await rtcPc.setLocalDescription(answer);
              await postRtc(rtcRoomId, "answer", answer);
              $(".dm-call-status-text").textContent = text("Свързано ✓");
            } else if (ev.type === "answer" && isCaller && rtcPc.signalingState === "have-local-offer") {
              await rtcPc.setRemoteDescription(new RTCSessionDescription(ev.payload));
              $(".dm-call-status-text").textContent = text("Свързано ✓");
            } else if (ev.type === "ice" && ev.payload) {
              await rtcPc.addIceCandidate(new RTCIceCandidate(ev.payload)).catch(() => {});
            } else if (ev.type === "hangup") {
              $(".dm-call-status-text").textContent = text("Разговорът приключи.");
              setTimeout(closeCallOverlay, 1200);
            }
          }
        } catch {}
      }, 1200);
    } catch (err) {
      const msg =
        err?.name === "NotFoundError"
          ? text("Няма намерен микрофон/камера на това устройство.")
          : err?.name === "NotAllowedError"
            ? text("Разреши микрофона/камерата в браузъра.")
            : err?.message || text("Неуспешно свързване.");
      $(".dm-call-status-text").textContent = msg;
    }
  };

  $(".dm-call-mute-btn")?.addEventListener("click", (e) => {
    const audioTrack = rtcStream?.getAudioTracks?.()[0];
    if (!audioTrack) return;
    audioTrack.enabled = !audioTrack.enabled;
    e.currentTarget.textContent = audioTrack.enabled ? "🎤" : "🔇";
  });
  $(".dm-call-close-btn")?.addEventListener("click", closeCallOverlay);
  $(".dm-call-tts-btn")?.addEventListener("click", (e) => {
    callAutoTts = !callAutoTts;
    e.currentTarget.style.background = callAutoTts ? "rgba(0,240,255,0.28)" : "transparent";
  });

  const startVoiceCaption = (continuous, targetBtn) => {
    const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    if (!SR) {
      dmStatus(text("Браузърът не поддържа гласово разпознаване."));
      return;
    }
    if (callRec) {
      try { callRec.stop(); } catch {}
      callRec = null;
      if (targetBtn) targetBtn.style.background = "rgba(123,92,255,0.22)";
      return;
    }
    const rec = new SR();
    rec.lang = globalThis.NovariumLocale?.current?.() || "bg-BG";
    rec.continuous = continuous;
    rec.interimResults = false;
    rec.onresult = async (ev) => {
      const last = ev.results[ev.results.length - 1];
      const spoken = last?.[0]?.transcript?.trim();
      if (!spoken || !activePeer) return;
      await fetch("/api/dm", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: activePeer.id, body: spoken }),
      }).catch(() => {});
      await loadRoomMessages();
    };
    rec.onend = () => {
      callRec = null;
      if (targetBtn) targetBtn.style.background = "rgba(123,92,255,0.22)";
    };
    callRec = rec;
    if (targetBtn) targetBtn.style.background = "#dc2626";
    rec.start();
  };

  $(".dm-call-mic-btn")?.addEventListener("click", (e) => startVoiceCaption(true, e.currentTarget));
  $(".dm-mic-btn")?.addEventListener("click", (e) => startVoiceCaption(false, e.currentTarget));

  const parseCallLink = (body) => {
    const m = String(body || "").match(/nvcall:\/\/([a-zA-Z0-9_-]+)\?video=(0|1)/);
    return m ? { roomId: m[1], video: m[2] === "1" } : null;
  };

  const startCall = async (video) => {
    if (!activePeer) return;
    const roomId = `nv_${Math.random().toString(36).slice(2, 12)}`;
    const link = `nvcall://${roomId}?video=${video ? "1" : "0"}`;
    const label = video ? text("📹 Видео разговор — Присъедини се") : text("📞 Аудио разговор — Присъедини се");
    await fetch("/api/dm", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: activePeer.id, body: `${label} ${link}` }),
    }).catch(() => {});
    void openNativeCall(roomId, video, true);
    await loadRoomMessages();
  };

  $(".dm-voice-call-btn")?.addEventListener("click", () => void startCall(false));
  $(".dm-video-call-btn")?.addEventListener("click", () => void startCall(true));
  $(".dm-back-btn").addEventListener("click", closeRoom);
  $(".dm-refresh-btn").addEventListener("click", () => void loadChatDirectory());
  $(".dm-search").addEventListener("input", () => void loadChatDirectory());

  const loadChatDirectory = async () => {
    const q = $(".dm-search")?.value?.trim() || "";
    try {
      const [tRes, pRes] = await Promise.all([
        fetch("/api/dm", { credentials: "same-origin" }),
        fetch(`/api/dm/people${q ? `?q=${encodeURIComponent(q)}` : ""}`, { credentials: "same-origin" }),
      ]);
      const { threads = [] } = tRes.ok ? await tRes.json().catch(() => ({})) : {};
      const { people = [] } = pRes.ok ? await pRes.json().catch(() => ({})) : {};

      const threadsBox = $(".dm-threads");
      if (!threads.length) {
        threadsBox.innerHTML = `<p style="margin:0;opacity:0.7;font-size:0.86rem;">${text("Все още нямаш разговори — избери човек отдолу.")}</p>`;
      } else {
        threadsBox.replaceChildren(
          ...threads.map((t) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.style.cssText =
              "display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:14px;border:1px solid rgba(123,92,255,0.32);background:rgba(17,18,58,0.9);color:#fff;text-align:left;cursor:pointer;width:100%;";
            btn.innerHTML = `<span style="width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#7b5cff,#00f0ff);color:#05060f;font-weight:800;flex:0 0 36px;">${t.peerInitials || "П"}</span><span style="min-width:0;flex:1 1 auto;"><strong style="display:block;">${t.peerName || "Потребител"}</strong><small style="opacity:0.75;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${t.lastMessage || ""}</small></span>`;
            btn.addEventListener("click", () =>
              void openRoom({ id: t.peer, name: t.peerName, initials: t.peerInitials }),
            );
            return btn;
          }),
        );
      }

      const peopleBox = $(".dm-people");
      if (!people.length) {
        peopleBox.innerHTML = `<p style="margin:0;opacity:0.7;font-size:0.86rem;">${text("Щом други потребители отворят „Чат с хора“, ще се появят автоматично тук.")}</p>`;
      } else {
        peopleBox.replaceChildren(
          ...people.map((p) => {
            const row = document.createElement("div");
            row.style.cssText =
              "display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:14px;border:1px solid rgba(0,240,255,0.22);background:rgba(17,18,58,0.75);";
            const av = document.createElement("span");
            av.style.cssText =
              "width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#7b5cff,#00f0ff);color:#05060f;font-weight:800;flex:0 0 36px;";
            av.textContent = p.initials || "П";
            const name = document.createElement("strong");
            name.style.flex = "1 1 auto";
            name.textContent = p.name;
            const chatBtn = document.createElement("button");
            chatBtn.type = "button";
            chatBtn.className = "primary";
            chatBtn.style.cssText = "padding:6px 12px;border-radius:999px;font-size:0.84rem;";
            chatBtn.textContent = `💬 ${text("Пиши")}`;
            chatBtn.addEventListener("click", () => void openRoom(p));
            row.append(av, name, chatBtn);
            return row;
          }),
        );
      }
    } catch {}
  };

  const loadRoomMessages = async () => {
    if (!activePeer) return;
    const box = $(".dm-messages");
    try {
      const res = await fetch(`/api/dm/${encodeURIComponent(activePeer.id)}`, { credentials: "same-origin" });
      if (!res.ok) return;
      const { messages = [] } = await res.json().catch(() => ({}));
      if (messages.length > lastMsgCount && lastMsgCount > 0) {
        const newest = messages[messages.length - 1];
        if (newest && !newest.isMine) {
          const callInfo = parseCallLink(newest.body);
          if (callInfo && $(".dm-call-overlay")?.hidden) {
            playRingtone();
            alertBanner.innerHTML = `
              <div style="font-weight:700;">${callInfo.video ? "📹" : "📞"} ${text("Входящо обаждане от")} ${activePeer?.name || text("Потребител")}</div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="dm-accept-call primary" style="flex:1;">✓ ${text("Приеми")}</button>
                <button type="button" class="dm-decline-call" style="flex:1;background:#b91c1c;color:#fff;border:0;border-radius:10px;padding:8px;cursor:pointer;">✕ ${text("Откажи")}</button>
              </div>`;
            alertBanner.hidden = false;
            alertBanner.querySelector(".dm-accept-call")?.addEventListener("click", () => {
              stopRing();
              alertBanner.hidden = true;
              void openNativeCall(callInfo.roomId, callInfo.video, false);
            });
            alertBanner.querySelector(".dm-decline-call")?.addEventListener("click", () => {
              stopRing();
              alertBanner.hidden = true;
            });
          } else {
            playPing();
          }
        }
      }
      lastMsgCount = messages.length;
      if (!messages.length) {
        box.innerHTML = `<p style="text-align:center;opacity:0.7;margin:20px 0;">${text("Напиши първото съобщение до")} ${activePeer.name}!</p>`;
        return;
      }
      const rendered = await Promise.all(
        messages.map(async (m) => {
          const wrap = document.createElement("div");
          wrap.style.cssText = `display:flex;flex-direction:column;align-items:${m.isMine ? "flex-end" : "flex-start"};`;
          const bubble = document.createElement("div");
          bubble.style.cssText = `max-width:82%;padding:10px 12px;border-radius:16px;font-size:0.92rem;background:${
            m.isMine ? "linear-gradient(135deg,#7b5cff,#4f46e5)" : "rgba(26,29,76,0.95)"
          };color:#fff;border:1px solid ${m.isMine ? "rgba(0,240,255,0.4)" : "rgba(123,92,255,0.3)"};`;
          if (m.body) {
            const callInfo = parseCallLink(m.body);
            const tr = !m.isMine && !callInfo
              ? await translateMessage(m.body)
              : { translated: m.body, sameLanguage: true };
            const p = document.createElement("div");
            if (callInfo) {
              const callBtn = document.createElement("button");
              callBtn.type = "button";
              callBtn.textContent = callInfo.video ? `📹 ${text("Видео разговор — Присъедини се")} →` : `📞 ${text("Аудио разговор — Присъедини се")} →`;
              callBtn.style.cssText = "color:#00f0ff;font-weight:700;text-decoration:underline;background:transparent;border:0;padding:0;cursor:pointer;text-align:left;";
              callBtn.addEventListener("click", () => void openNativeCall(callInfo.roomId, callInfo.video, false));
              p.appendChild(callBtn);
            } else {
              p.textContent = tr.translated || m.body;
              const speakBtn = document.createElement("button");
              speakBtn.type = "button";
              speakBtn.title = text("Чуй на глас");
              speakBtn.textContent = "🔊";
              speakBtn.style.cssText = "margin-left:6px;border:0;background:transparent;color:#00f0ff;cursor:pointer;font-size:0.85rem;";
              speakBtn.addEventListener("click", () => speakText(tr.translated || m.body));
              p.appendChild(speakBtn);
              if (!tr.sameLanguage) {
                const badge = document.createElement("small");
                badge.style.cssText = "display:block;font-size:0.72rem;opacity:0.72;margin-top:3px;";
                badge.textContent = `🌐 ${text("Преведено")} (${m.body})`;
                p.appendChild(badge);
              }
            }
            bubble.appendChild(p);
          }
          if (m.attachment?.dataUrl) {
            if (String(m.attachment.mimeType || "").startsWith("image/")) {
              const img = document.createElement("img");
              img.src = m.attachment.dataUrl;
              img.alt = m.attachment.name || "Снимка";
              img.style.cssText = "max-width:100%;max-height:220px;border-radius:10px;margin-top:6px;display:block;";
              bubble.appendChild(img);
            } else {
              const link = document.createElement("a");
              link.href = m.attachment.dataUrl;
              link.download = m.attachment.name || "file";
              link.textContent = `📎 ${m.attachment.name || "Файл"}`;
              link.style.cssText = "display:inline-block;margin-top:6px;color:#00f0ff;text-decoration:underline;";
              bubble.appendChild(link);
            }
          }
          const foot = document.createElement("div");
          foot.style.cssText = "display:flex;align-items:center;gap:6px;margin-top:4px;font-size:0.74rem;opacity:0.8;";
          const time = document.createElement("span");
          time.textContent = String(m.createdAt || "").slice(11, 16);
          foot.appendChild(time);
          for (const emoji of ["❤️", "👍"]) {
            const btn = document.createElement("button");
            btn.type = "button";
            const count = Array.isArray(m.reactions?.[emoji]) ? m.reactions[emoji].length : 0;
            btn.textContent = count ? `${emoji} ${count}` : emoji;
            btn.style.cssText = "padding:1px 6px;border-radius:999px;border:0;background:rgba(255,255,255,0.12);color:#fff;cursor:pointer;font-size:0.75rem;";
            btn.addEventListener("click", async () => {
              await fetch(`/api/dm/${encodeURIComponent(m.id)}/react`, {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ emoji }),
              });
              await loadRoomMessages();
            });
            foot.appendChild(btn);
          }
          bubble.appendChild(foot);
          wrap.appendChild(bubble);
          return wrap;
        }),
      );
      box.replaceChildren(...rendered);
      box.scrollTop = box.scrollHeight;
      const captionsBox = $(".dm-call-captions");
      if (captionsBox && !$(".dm-call-overlay")?.hidden) {
        const recent = messages.filter((m) => m.body && !parseCallLink(m.body)).slice(-4);
        const lines = await Promise.all(
          recent.map(async (m) => {
            const tr = !m.isMine ? await translateMessage(m.body) : { translated: m.body };
            const div = document.createElement("div");
            div.style.cssText = `padding:4px 8px;border-radius:8px;background:${m.isMine ? "rgba(123,92,255,0.22)" : "rgba(0,240,255,0.14)"};`;
            div.textContent = `${m.isMine ? text("Аз") : activePeer?.name || ""}: ${tr.translated || m.body}`;
            return div;
          }),
        );
        captionsBox.replaceChildren(...lines);
        if (callAutoTts && recent.length) {
          const lastMsg = recent[recent.length - 1];
          if (lastMsg && !lastMsg.isMine && messages.length > lastMsgCount) {
            const tr = await translateMessage(lastMsg.body);
            speakText(tr.translated || lastMsg.body);
          }
        }
      }
    } catch {}
  };

  const readFileAsDataUrl = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(text("Файлът не можа да се прочете.")));
      reader.readAsDataURL(file);
    });

  $(".dm-composer").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activePeer) return;
    const form = event.currentTarget;
    const body = form.elements.body.value.trim();
    const file = form.elements.file?.files?.[0] || null;
    if (!body && !file) return;
    dmStatus(text("Изпращане…"));
    try {
      const attachment = file ? await prepareAttachment(file) : null;
      const res = await fetch("/api/dm", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: activePeer.id, body, attachment }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || text("Неуспешно изпращане."));
      form.elements.body.value = "";
      if (form.elements.file) form.elements.file.value = "";
      dmStatus("");
      await loadRoomMessages();
    } catch (err) {
      dmStatus(err.message);
    }
  });

  const close = () => {
    clearInterval(pollTimer);
    dialog.hidden = true;
  };
  $(".share-close").addEventListener("click", close);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });

  const openCommunity = async (initialTab = "feed") => {
    dialog.hidden = false;
    setTab(initialTab);
    if (initialTab === "feed") {
      status(text("Зареждане…"));
      try {
        renderFeed(await call("GET"));
        status("");
      } catch (err) {
        status(err.message);
      }
    }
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

  let ringInterval = null;
  const stopRing = () => {
    clearInterval(ringInterval);
    ringInterval = null;
  };
  const playRingtone = () => {
    const tone = () => {
      try {
        const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(660, ctx.currentTime);
        osc.frequency.setValueAtTime(880, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.46);
      } catch {}
    };
    stopRing();
    tone();
    ringInterval = setInterval(tone, 1400);
    setTimeout(stopRing, 18000);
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

  let seenLastAt = new Map();
  let bgInitialized = false;
  const checkIncoming = async () => {
    if (document.hidden || (!dialog.hidden && activeTab === "chat" && activePeer)) return;
    try {
      const res = await fetch("/api/dm", { credentials: "same-origin" });
      if (!res.ok) return;
      const { threads = [] } = await res.json().catch(() => ({}));
      if (!bgInitialized) {
        for (const t of threads) seenLastAt.set(t.peer, t.lastAt);
        bgInitialized = true;
        return;
      }
      for (const t of threads) {
        const prev = seenLastAt.get(t.peer);
        if (t.lastAt && t.lastAt !== prev) {
          seenLastAt.set(t.peer, t.lastAt);
          if (t.fromMe) continue;
          const incomingCall = parseCallLink(t.lastMessage);
          setToolbarBadge(true);
          if (incomingCall) {
            playRingtone();
            alertBanner.innerHTML = `
              <div style="font-weight:700;">${incomingCall.video ? "📹" : "📞"} ${text("Входящо обаждане от")} ${t.peerName || text("Потребител")}</div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="dm-accept-call primary" style="flex:1;">✓ ${text("Приеми")}</button>
                <button type="button" class="dm-decline-call" style="flex:1;background:#b91c1c;color:#fff;border:0;border-radius:10px;padding:8px;cursor:pointer;">✕ ${text("Откажи")}</button>
              </div>`;
            alertBanner.hidden = false;
            alertBanner.querySelector(".dm-accept-call")?.addEventListener("click", () => {
              stopRing();
              alertBanner.hidden = true;
              setToolbarBadge(false);
              void openCommunity("chat").then(async () => {
                await openRoom({ id: t.peer, name: t.peerName, initials: t.peerInitials });
                void openNativeCall(incomingCall.roomId, incomingCall.video, false);
              });
            });
            alertBanner.querySelector(".dm-decline-call")?.addEventListener("click", () => {
              stopRing();
              alertBanner.hidden = true;
            });
          } else {
            playPing();
            alertBanner.innerHTML = `
              <div style="font-weight:700;">💬 ${text("Ново съобщение от")} ${t.peerName || text("Потребител")}</div>
              <div style="font-size:0.86rem;opacity:0.9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${t.lastMessage || ""}</div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="dm-open-msg primary" style="flex:1;">${text("Отвори чата")}</button>
                <button type="button" class="dm-dismiss-msg" style="padding:6px 10px;border-radius:10px;border:1px solid rgba(123,92,255,0.4);background:transparent;color:#fff;cursor:pointer;">✕</button>
              </div>`;
            alertBanner.hidden = false;
            alertBanner.querySelector(".dm-open-msg")?.addEventListener("click", () => {
              alertBanner.hidden = true;
              setToolbarBadge(false);
              void openCommunity("chat").then(() =>
                openRoom({ id: t.peer, name: t.peerName, initials: t.peerInitials }),
              );
            });
            alertBanner.querySelector(".dm-dismiss-msg")?.addEventListener("click", () => {
              alertBanner.hidden = true;
            });
          }
        }
      }
    } catch {}
  };
  setTimeout(() => void checkIncoming(), 5000);
  setInterval(() => void checkIncoming(), 20000);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountToolbarButton);
  } else {
    mountToolbarButton();
  }
})();
