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
      <details class="community-dm-box" style="margin:8px 0 12px;padding:10px;border:1px solid rgba(0,240,255,0.28);border-radius:12px;">
        <summary style="cursor:pointer;font-weight:700;">💬 ${text("Лични съобщения (Чат между потребители)")}</summary>
        <form class="community-dm-form" style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
          <input name="to" type="email" placeholder="${text("Имейл на потребителя")}" required />
          <input name="body" type="text" maxlength="1000" placeholder="${text("Напиши лично съобщение…")}" />
          <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;cursor:pointer;">
            <span>📎 ${text("Снимка / Файл (до 350 KB):")}</span>
            <input name="file" type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,text/csv" style="width:auto;font-size:0.8rem;" />
          </label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="submit" class="primary">${text("Изпрати")}</button>
            <button type="button" class="community-dm-refresh">🔄 ${text("Обнови")}</button>
          </div>
        </form>
        <p class="community-dm-status" role="status" style="font-size:0.85rem;margin:6px 0 0;"></p>
        <ul class="community-dm-threads" style="list-style:none;padding:0;margin:8px 0 0;display:flex;flex-direction:column;gap:6px;"></ul>
        <div class="community-dm-messages" style="display:flex;flex-direction:column;gap:6px;margin-top:8px;"></div>
      </details>
      <form class="community-form">
        <select name="category" class="avatar-role-select"></select>
        <input name="title" type="text" maxlength="120" required />
        <textarea name="body" rows="2" maxlength="1200" required></textarea>
        <button type="submit" class="primary"></button>
      </form>
      <p class="share-status" role="status"></p>
      <div class="community-filters" style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 8px;"></div>
      <ul class="community-list"></ul>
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

  let activeDmPeer = "";

  const renderDmMessages = async (peer) => {
    activeDmPeer = peer;
    const box = $(".community-dm-messages");
    if (!box || !peer) return;
    const form = $(".community-dm-form");
    if (form && form.elements.to) form.elements.to.value = peer;
    try {
      const res = await fetch(`/api/dm/${encodeURIComponent(peer)}`, { credentials: "same-origin" });
      if (!res.ok) return;
      const { messages = [] } = await res.json().catch(() => ({}));
      const nodes = messages.map((m) => {
        const card = document.createElement("div");
        card.style.cssText =
          "padding:8px 10px;border-radius:10px;background:rgba(15,17,52,0.85);border:1px solid rgba(123,92,255,0.3);font-size:0.88rem;";
        const meta = document.createElement("div");
        meta.style.cssText = "font-size:0.76rem;opacity:0.75;margin-bottom:4px;";
        meta.textContent = `${m.fromName || m.from} · ${String(m.createdAt || "").slice(11, 16)}`;
        card.appendChild(meta);
        if (m.body) {
          const p = document.createElement("div");
          p.textContent = m.body;
          card.appendChild(p);
        }
        if (m.attachment?.dataUrl) {
          if (String(m.attachment.mimeType || "").startsWith("image/")) {
            const img = document.createElement("img");
            img.src = m.attachment.dataUrl;
            img.alt = m.attachment.name || "Снимка";
            img.style.cssText = "max-width:100%;max-height:200px;border-radius:8px;margin-top:6px;display:block;";
            card.appendChild(img);
          } else {
            const link = document.createElement("a");
            link.href = m.attachment.dataUrl;
            link.download = m.attachment.name || "file";
            link.textContent = `📎 ${m.attachment.name || "Изтегли файл"}`;
            link.style.cssText = "display:inline-block;margin-top:6px;color:#00f0ff;text-decoration:underline;";
            card.appendChild(link);
          }
        }
        const reactRow = document.createElement("div");
        reactRow.style.cssText = "display:flex;gap:6px;margin-top:6px;";
        for (const emoji of ["❤️", "👍"]) {
          const btn = document.createElement("button");
          btn.type = "button";
          const count = Array.isArray(m.reactions?.[emoji]) ? m.reactions[emoji].length : 0;
          btn.textContent = count ? `${emoji} ${count}` : emoji;
          btn.style.cssText = "padding:2px 8px;font-size:0.78rem;border-radius:999px;";
          btn.addEventListener("click", async () => {
            await fetch(`/api/dm/${encodeURIComponent(m.id)}/react`, {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ emoji }),
            });
            await renderDmMessages(peer);
          });
          reactRow.appendChild(btn);
        }
        card.appendChild(reactRow);
        return card;
      });
      box.replaceChildren(...nodes);
    } catch {}
  };

  const loadDmThreads = async () => {
    const list = $(".community-dm-threads");
    if (!list) return;
    try {
      const res = await fetch("/api/dm", { credentials: "same-origin" });
      if (!res.ok) return;
      const { threads = [] } = await res.json().catch(() => ({}));
      if (!threads.length) {
        const li = document.createElement("li");
        li.style.fontSize = "0.85rem";
        li.textContent = text("Все още нямаш лични разговори.");
        list.replaceChildren(li);
        return;
      }
      list.replaceChildren(
        ...threads.map((t) => {
          const li = document.createElement("li");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.style.cssText =
            "width:100%;text-align:left;padding:6px 8px;border-radius:8px;background:rgba(123,92,255,0.14);font-size:0.88rem;cursor:pointer;";
          btn.textContent = `${t.peer}: ${t.lastMessage}`;
          btn.addEventListener("click", () => void renderDmMessages(t.peer));
          li.appendChild(btn);
          return li;
        }),
      );
      if (activeDmPeer) await renderDmMessages(activeDmPeer);
    } catch {}
  };

  $(".community-dm-box")?.addEventListener("toggle", (event) => {
    if (event.currentTarget.open) void loadDmThreads();
  });

  $(".community-dm-refresh")?.addEventListener("click", () => void loadDmThreads());

  const readFileAsDataUrl = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(text("Файлът не можа да се прочете.")));
      reader.readAsDataURL(file);
    });

  $(".community-dm-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const dmStatus = $(".community-dm-status");
    const form = event.currentTarget;
    const to = form.elements.to.value.trim();
    const body = form.elements.body.value.trim();
    const file = form.elements.file?.files?.[0] || null;
    dmStatus.textContent = text("Изпращане…");
    try {
      let attachment = null;
      if (file) {
        if (file.size > 350 * 1024) {
          throw new Error(text("Файлът трябва да е до 350 KB."));
        }
        const dataUrl = await readFileAsDataUrl(file);
        attachment = { name: file.name, mimeType: file.type || "application/octet-stream", dataUrl };
      }
      const res = await fetch("/api/dm", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, body, attachment }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || text("Неуспешно изпращане."));
      form.elements.body.value = "";
      if (form.elements.file) form.elements.file.value = "";
      dmStatus.textContent = text("✓ Съобщението е изпратено.");
      activeDmPeer = to;
      await loadDmThreads();
    } catch (error) {
      dmStatus.textContent = error.message;
    }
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

  let activeCategory = "";
  let lastFeedData = { posts: [], categories: [] };

  const render = (data = lastFeedData) => {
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
            render(lastFeedData);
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
