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
