(() => {
  // "Моите рутини": reusable work & personal automation routines runnable in 1 click.
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "share-dialog routines-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.innerHTML = `
    <div class="share-card">
      <div class="share-head"><h2></h2><button type="button" class="share-close" aria-label="${text("Затвори")}">✕</button></div>
      <p class="share-note"></p>
      <div class="routines-starters"></div>
      <form class="community-form routines-form">
        <select name="schedule" class="avatar-role-select"></select>
        <input name="title" type="text" maxlength="100" required />
        <textarea name="prompt" rows="2" maxlength="800" required></textarea>
        <button type="submit" class="primary"></button>
      </form>
      <p class="share-status" role="status"></p>
      <div class="routines-reminder-bar" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:6px 0 10px;font-size:0.88rem;">
        <label style="display:inline-flex;align-items:center;gap:6px;">
          🔔 <span>${text("Напомняне в:")}</span>
          <input type="time" class="routines-reminder-time" value="08:30" style="width:auto;" />
        </label>
        <button type="button" class="routines-reminder-btn">${text("Включи напомняне")}</button>
        <button type="button" class="routines-reminder-off">${text("Изключи напомняне")}</button>
        <small>${text("Само докато страницата е отворена и активна; не е фоново известие.")}</small>
      </div>
      <div class="routines-google-actions" style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px;">
        <button type="button" class="avatar-role-chip" data-gws="docs">📄 ${text("Нов Google Doc")}</button>
        <button type="button" class="avatar-role-chip" data-gws="sheets">📊 ${text("Нов Google Sheet")}</button>
        <button type="button" class="avatar-role-chip" data-gws="slides">📽️ ${text("Нов Google Slide")}</button>
        <button type="button" class="avatar-role-chip" data-gws="tasks">✅ ${text("Нова Google задача")}</button>
      </div>
      <ul class="community-list routines-list"></ul>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("Моите рутини");
  $(".share-note").textContent = text(
    "Задай повтарящи се работни или лични задачи. Аватарът ги подготвя с 1 клик, за да имаш време за хобитата и живота си.",
  );
  $('.routines-form input[name="title"]').placeholder = text("Име на рутината (напр. Сутрешен план)");
  $('.routines-form textarea[name="prompt"]').placeholder = text("Какво да подготви аватарът…");
  $('.routines-form button[type="submit"]').textContent = text("Запази рутина");

  const status = (msg) => ($(".share-status").textContent = msg || "");
  const close = () => (dialog.hidden = true);

  const call = async (method, path = "", body) => {
    const res = await fetch(`/api/routines${path}`, {
      method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || text("Нещо се обърка."));
    return data;
  };

  const runInChat = (routine) => {
    close();
    const input = document.getElementById("chatInput");
    const sendBtn = document.getElementById("sendBtn");
    if (input) {
      input.value = routine.prompt || "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      if (sendBtn && !sendBtn.disabled) sendBtn.click();
    }
  };

  const render = ({ items = [], schedules = [], starters = [] }) => {
    const select = $('.routines-form select[name="schedule"]');
    if (!select.options.length && schedules.length) {
      for (const s of schedules) {
        const opt = document.createElement("option");
        opt.value = s.id;
        opt.textContent = text(s.label);
        select.appendChild(opt);
      }
    }
    const schedMap = new Map(schedules.map((s) => [s.id, text(s.label)]));

    const startersBox = $(".routines-starters");
    if (!items.length && starters.length) {
      startersBox.replaceChildren(
        ...starters.map((st) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "avatar-role-chip";
          btn.textContent = `+ ${text(st.title)}`;
          btn.addEventListener("click", async () => {
            status(text("Добавяне…"));
            try {
              render(await call("POST", "", st));
              status(text("Рутината е добавена."));
            } catch (e) {
              status(e.message);
            }
          });
          return btn;
        }),
      );
    } else {
      startersBox.replaceChildren();
    }

    const list = $(".routines-list");
    if (!items.length) {
      const empty = document.createElement("li");
      empty.textContent = text("Избери готов шаблон отгоре или създай своя рутина.");
      list.replaceChildren(empty);
      return;
    }

    list.replaceChildren(
      ...items.map((item) => {
        const li = document.createElement("li");
        const content = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = item.title;
        const meta = document.createElement("small");
        meta.textContent = ` · ${schedMap.get(item.schedule) || item.schedule}`;
        const p = document.createElement("p");
        p.textContent = item.prompt;
        content.append(title, meta, p);

        const actions = document.createElement("div");
        actions.className = "cause-actions";
        const runBtn = document.createElement("button");
        runBtn.type = "button";
        runBtn.className = "cause-like on";
        runBtn.textContent = `▶ ${text("Пусни")}`;
        runBtn.addEventListener("click", async () => {
          try {
            const data = await call("POST", `/${encodeURIComponent(item.id)}/run`);
            runInChat(data.run || item);
          } catch (e) {
            status(e.message);
          }
        });
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "cause-remove";
        delBtn.textContent = text("Изтрий");
        delBtn.addEventListener("click", async () => {
          try {
            render(await call("DELETE", `/${encodeURIComponent(item.id)}`));
          } catch (e) {
            status(e.message);
          }
        });
        actions.append(runBtn, delBtn);
        li.append(content, actions);
        return li;
      }),
    );
  };

  $(".routines-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    status(text("Записване…"));
    try {
      const data = await call("POST", "", {
        schedule: form.schedule.value,
        title: form.title.value,
        prompt: form.prompt.value,
      });
      form.title.value = "";
      form.prompt.value = "";
      render(data);
      status(text("Рутината е запазена!"));
    } catch (error) {
      status(error.message);
    }
  });

  // The previous device-global key is intentionally not migrated. Only
  // a signed-in profile can opt in; permission is never requested on load.
  const ACTIVE_PROFILE = "novariumRoutineReminderActive:v2";
  let reminderKey = null, lastFiredDay = "", identityGeneration = 0;
  const timeInput = $(".routines-reminder-time");
  const reminderBtn = $(".routines-reminder-btn");
  const reminderOff = $(".routines-reminder-off");
  const validTime = value => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);
  function setIdentity(user, publish = true) {
    const key = typeof user?.id === "string" && user.id
      ? "novariumRoutineReminderTime:v2:" + encodeURIComponent(String(user.authProvider || "identity-platform") + ":" + user.id)
      : null;
    if (publish) try {
      if (key) localStorage.setItem(ACTIVE_PROFILE, key);
      else localStorage.removeItem(ACTIVE_PROFILE);
    } catch {}
    if (key === reminderKey) return;
    identityGeneration++;
    reminderKey = key;
    lastFiredDay = "";
    timeInput.value = "08:30";
    reminderBtn.disabled = reminderOff.disabled = !key;
    status("");
    if (key) try {
      const saved = localStorage.getItem(key);
      if (validTime(saved)) timeInput.value = saved;
    } catch {}
  }
  reminderBtn.disabled = reminderOff.disabled = true;
  globalThis.NovariumRoutines = Object.freeze({setIdentity});
  globalThis.addEventListener("storage", event => {
    if (event.key === ACTIVE_PROFILE && event.newValue !== reminderKey) setIdentity(null, false);
  });
  reminderBtn?.addEventListener("click", async () => {
    const key = reminderKey, generation = identityGeneration;
    const chosen = timeInput?.value;
    if (!key || !validTime(chosen)) return;
    const permission = await globalThis.NovariumNotifications?.request?.();
    if (generation !== identityGeneration || key !== reminderKey) return;
    if (permission !== "granted") {
      try { localStorage.removeItem(key); } catch {}
      status(text("Известията не са разрешени. Напомнянето не е включено."));
      return;
    }
    try {
      localStorage.setItem(key, chosen);
      status(`${text("✓ Запазен час за активната страница:")} ${chosen}. ${text("Не работи при затворено приложение.")}`);
    } catch {
      status(text("Часът не можа да се запази. Напомнянето не е потвърдено."));
    }
  });
  reminderOff?.addEventListener("click", () => {
    if (!reminderKey) return;
    identityGeneration++;
    try { localStorage.removeItem(reminderKey); status(text("Напомнянето е изключено.")); }
    catch { status(text("Изключването не е потвърдено.")); }
    lastFiredDay = "";
  });
  setInterval(() => {
    try {
      if (!reminderKey || document.hidden || globalThis.NovariumNotifications?.permission?.() !== "granted") return;
      const target = localStorage.getItem(reminderKey);
      if (!validTime(target)) return;
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const dayKey = `${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`;
      if (hhmm === target && lastFiredDay !== dayKey) {
        lastFiredDay = dayKey;
        globalThis.NovariumNotifications?.notify?.("NovariumAI", text("Имаш напомняне. Отвори приложението."));
      }
    } catch {}
  }, 30000);

  dialog.querySelectorAll("[data-gws]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const kind = btn.dataset.gws;
      const title = globalThis.prompt?.(text("Въведи заглавие:"))?.trim();
      if (!title) return;
      status(text("Създаване в Google…"));
      try {
        const res = await fetch(`/api/google/${kind}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || text("Свържи Google профила си от Настройки → Инструменти."));
        const url = data.url || data.spreadsheetUrl || data.documentUrl || data.presentationUrl;
        status(url ? `${text("✓ Създадено:")} ${url}` : text("✓ Създадено успешно в Google."));
        if (url) globalThis.open?.(url, "_blank", "noopener");
      } catch (error) {
        status(error.message);
      }
    });
  });

  $(".share-close").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });
  document.addEventListener("novarium:routines", async () => {
    dialog.hidden = false;
    status(text("Зареждане…"));
    try {
      render(await call("GET"));
      status("");
    } catch (error) {
      status(error.message);
    }
  });
})();
