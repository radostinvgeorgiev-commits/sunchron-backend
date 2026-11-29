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
        <button type="button" class="community-tab is-active" data-tab="feed" style="padding:8px 14px;border-radius:999px;border:1px solid rgba(0,240,255,0.5);background:rgba(123,92,255,0.3);color:#fff;font-weight:700;cursor:pointer;">🌐 ${text("Социална мрежа")}</button>
        <button type="button" class="community-tab" data-tab="chat" style="padding:8px 14px;border-radius:999px;border:1px solid rgba(123,92,255,0.35);background:transparent;color:#cbd5e1;font-weight:700;cursor:pointer;">💬 ${text("Чат с хора")}</button>
        <button type="button" class="share-close" aria-label="${text("Затвори")}" style="margin-left:auto;width:36px;height:36px;border-radius:50%;border:1px solid rgba(123,92,255,0.4);background:transparent;color:#fff;font-size:1.1rem;cursor:pointer;">✕</button>
      </header>

      <section class="community-pane" data-pane="feed" style="flex:1 1 auto;overflow-y:auto;padding:14px;max-width:760px;width:100%;margin:0 auto;">
        <p class="share-note" style="margin:0 0 10px;opacity:0.85;font-size:0.88rem;"></p>
        <form class="community-form" style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:14px;background:rgba(17,18,58,0.85);border:1px solid rgba(123,92,255,0.32);margin-bottom:12px;">
          <select name="category" class="avatar-role-select"></select>
          <input name="title" type="text" maxlength="120" required />
          <textarea name="body" rows="2" maxlength="1200" required></textarea>
          <button type="submit" class="primary"></button>
        </form>
        <p class="share-status" role="status" style="min-height:1.2em;font-size:0.88rem;color:#00f0ff;"></p>
        <div class="community-filters" style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px;"></div>
        <ul class="community-list" style="list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:10px;"></ul>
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
          <div class="dm-room-head" style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid rgba(123,92,255,0.28);background:rgba(17,18,58,0.9);">
            <button type="button" class="dm-back-btn" style="padding:6px 10px;border-radius:10px;border:1px solid rgba(123,92,255,0.4);background:transparent;color:#fff;cursor:pointer;">← ${text("Назад")}</button>
            <div class="dm-peer-avatar" style="width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#7b5cff,#00f0ff);color:#05060f;font-weight:800;font-size:0.82rem;"></div>
            <strong class="dm-peer-name" style="font-size:0.98rem;"></strong>
          </div>
          <div class="dm-messages" style="flex:1 1 auto;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px;"></div>
          <p class="dm-status" role="status" style="margin:0;padding:0 14px;font-size:0.82rem;color:#00f0ff;"></p>
          <form class="dm-composer" style="display:flex;align-items:center;gap:6px;padding:10px 12px;border-top:1px solid rgba(123,92,255,0.3);background:rgba(15,17,52,0.98);">
            <label title="${text("Прикачи снимка или файл (до 350 KB)")}" style="width:38px;height:38px;border-radius:50%;display:grid;place-items:center;border:1px solid rgba(0,240,255,0.4);background:rgba(123,92,255,0.2);cursor:pointer;flex:0 0 38px;">
              📎
              <input name="file" type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,text/csv" hidden />
            </label>
            <input name="body" type="text" maxlength="1000" placeholder="${text("Напиши съобщение…")}" style="flex:1 1 auto;padding:10px 12px;border-radius:999px;border:1px solid rgba(123,92,255,0.45);background:#11123a;color:#fff;min-width:0;" />
            <button type="submit" class="primary" style="width:40px;height:40px;border-radius:50%;padding:0;flex:0 0 40px;">➤</button>
          </form>
        </div>
      </section>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);

  $(".share-note").textContent = text(
    "Споделяй идеи, творения, каузи и хобита с хората в NovariumAI. Имейлите никога не се показват.",
  );
  $('.community-form input[name="title"]').placeholder = text("Заглавие (напр. Моят нов дизайн / Идея за кауза)");
  $('.community-form textarea[name="body"]').placeholder = text("Разкажи накратко какво споделяш…");
  $('.community-form button[type="submit"]').textContent = text("Сподели в Социалната мрежа");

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
  };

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
        body.textContent = post.body;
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
        actions.appendChild(likeBtn);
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
        li.append(meta, title, body, actions);
        return li;
      }),
    );
  };

  $(".community-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    status(text("Споделяне…"));
    try {
      const data = await call("POST", "", {
        category: form.elements.category.value,
        title: form.elements.title.value,
        body: form.elements.body.value,
      });
      form.elements.title.value = "";
      form.elements.body.value = "";
      status(text("✓ Публикувано в Социалната мрежа."));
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
      if (!dialog.hidden && activeTab === "chat" && activePeer) void loadRoomMessages();
    }, 5000);
  };

  const closeRoom = () => {
    activePeer = null;
    clearInterval(pollTimer);
    $(".dm-room-view").hidden = true;
    $(".dm-list-view").hidden = false;
    void loadChatDirectory();
  };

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
      if (!messages.length) {
        box.innerHTML = `<p style="text-align:center;opacity:0.7;margin:20px 0;">${text("Напиши първото съобщение до")} ${activePeer.name}!</p>`;
        return;
      }
      box.replaceChildren(
        ...messages.map((m) => {
          const wrap = document.createElement("div");
          wrap.style.cssText = `display:flex;flex-direction:column;align-items:${m.isMine ? "flex-end" : "flex-start"};`;
          const bubble = document.createElement("div");
          bubble.style.cssText = `max-width:82%;padding:10px 12px;border-radius:16px;font-size:0.92rem;background:${
            m.isMine ? "linear-gradient(135deg,#7b5cff,#4f46e5)" : "rgba(26,29,76,0.95)"
          };color:#fff;border:1px solid ${m.isMine ? "rgba(0,240,255,0.4)" : "rgba(123,92,255,0.3)"};`;
          if (m.body) {
            const p = document.createElement("div");
            p.textContent = m.body;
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
      box.scrollTop = box.scrollHeight;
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
      let attachment = null;
      if (file) {
        if (file.size > 350 * 1024) throw new Error(text("Файлът трябва да е до 350 KB."));
        const dataUrl = await readFileAsDataUrl(file);
        attachment = { name: file.name, mimeType: file.type || "application/octet-stream", dataUrl };
      }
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
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountToolbarButton);
  } else {
    mountToolbarButton();
  }
})();
