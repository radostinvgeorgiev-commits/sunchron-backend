(() => {
  // "Общност" (Community Feed): share ideas, creations, causes, tips, and hobbies
  // with likes, comments, and report/moderation controls.
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "share-dialog community-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.innerHTML = `
    <div class="share-card">
      <div class="share-head"><h2></h2><button type="button" class="share-close" aria-label="${text("Затвори")}">✕</button></div>
      <p class="share-note"></p>
      <form class="causes-form community-form">
        <select name="category" class="avatar-role-select"></select>
        <input name="title" type="text" maxlength="120" required />
        <textarea name="body" rows="2" maxlength="1200" required></textarea>
        <button type="submit" class="primary"></button>
      </form>
      <p class="share-status" role="status"></p>
      <ul class="causes-list community-list"></ul>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("Общност");
  $(".share-note").textContent = text(
    "Споделяй идеи, творения, каузи и хобита с останалите в NovariumAI. Имейлите и личните данни никога не се показват.",
  );
  $('.community-form input[name="title"]').placeholder = text("Заглавие (напр. Моят нов дизайн / Идея за кауза)");
  $('.community-form textarea[name="body"]').placeholder = text("Разкажи накратко какво споделяш…");
  $('.community-form button[type="submit"]').textContent = text("Сподели в Общност");

  const status = (msg) => ($(".share-status").textContent = msg || "");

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

  const render = ({ posts = [], categories = [] }) => {
    const select = $('.community-form select[name="category"]');
    if (!select.options.length && categories.length) {
      for (const cat of categories) {
        const opt = document.createElement("option");
        opt.value = cat.id;
        opt.textContent = text(cat.label);
        select.appendChild(opt);
      }
    }
    const catMap = new Map(categories.map((c) => [c.id, text(c.label)]));
    const list = $(".community-list");
    if (!posts.length) {
      const empty = document.createElement("li");
      empty.textContent = text("Все още няма публикации. Бъди първият, който споделя!");
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(
      ...posts.map((post) => {
        const li = document.createElement("li");
        if (post.hidden) li.className = "cause-hidden";
        const content = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = `[${catMap.get(post.category) || post.category}] ${post.title}`;
        const meta = document.createElement("small");
        meta.textContent = ` · ${post.author}`;
        const body = document.createElement("p");
        body.textContent = post.body;
        content.append(title, meta, body);

        if (post.comments?.length) {
          const cList = document.createElement("div");
          cList.className = "community-comments";
          for (const c of post.comments) {
            const p = document.createElement("small");
            p.style.display = "block";
            p.textContent = `💬 ${c.author}: ${c.text}`;
            cList.appendChild(p);
          }
          content.appendChild(cList);
        }

        const actions = document.createElement("div");
        actions.className = "cause-actions";
        const likeBtn = document.createElement("button");
        likeBtn.type = "button";
        likeBtn.className = `cause-like${post.liked ? " on" : ""}`;
        likeBtn.textContent = `♥ ${post.likesCount || 0}`;
        likeBtn.addEventListener("click", async () => {
          try {
            render(await call("POST", `/${encodeURIComponent(post.id)}/like`));
          } catch (e) {
            status(e.message);
          }
        });
        actions.appendChild(likeBtn);

        const reportBtn = document.createElement("button");
        reportBtn.type = "button";
        reportBtn.className = "cause-remove";
        reportBtn.textContent = post.reported ? text("Докладвано") : text("Докладвай");
        reportBtn.disabled = Boolean(post.reported);
        reportBtn.addEventListener("click", async () => {
          try {
            render(await call("POST", `/${encodeURIComponent(post.id)}/report`));
            status(text("Благодарим, публикацията е отбелязана за преглед."));
          } catch (e) {
            status(e.message);
          }
        });
        actions.appendChild(reportBtn);

        if (post.canDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "cause-remove";
          delBtn.textContent = text("Изтрий");
          delBtn.addEventListener("click", async () => {
            try {
              render(await call("DELETE", `/${encodeURIComponent(post.id)}`));
            } catch (e) {
              status(e.message);
            }
          });
          actions.appendChild(delBtn);
        }

        li.append(content, actions);
        return li;
      }),
    );
  };

  $(".community-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    status(text("Публикуване…"));
    try {
      const data = await call("POST", "", {
        category: form.category.value,
        title: form.title.value,
        body: form.body.value,
      });
      form.title.value = "";
      form.body.value = "";
      render(data);
      status(text("Споделено в Общност!"));
    } catch (error) {
      status(error.message);
    }
  });

  const close = () => (dialog.hidden = true);
  $(".share-close").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });
  document.addEventListener("novarium:community", async () => {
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
