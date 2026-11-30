(() => {
  // Interface behaviours borrowed from the big multi-model apps. Each piece
  // reuses the existing buttons, so the original handlers keep working.
  const $ = (id) => document.getElementById(id);
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  // Single "Нов разговор" circle right next to the microphone in the composer.
  const newChatBtn = $("newChatBtn");
  const voiceBtn = $("voiceBtn");
  if (newChatBtn && voiceBtn?.parentElement) {
    newChatBtn.title = text("Нов разговор");
    newChatBtn.setAttribute("aria-label", text("Нов разговор"));
    voiceBtn.before(newChatBtn);
  }
  $("mobileNewChatBtn")?.addEventListener("click", () => $("newChatBtn")?.click());

  // "+" opens a small menu (file, Council) instead of the file picker.
  const attach = $("attachBtn");
  const composer = attach?.closest(".composer-wrap");
  const council = $("councilModeBtn");
  if (attach && composer) {
    const menu = document.createElement("div");
    menu.className = "plus-menu";
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    // Everyday actions only. The person's own things (avatar, day, Google,
    // causes) live in the "Моят аватар" group of the side menu, and the
    // specialist is picked at the top next to the model.
    menu.innerHTML = `
      <button type="button" role="menuitem" data-plus="file">
        <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
        <span>${text("Снимка или PDF")}<small>${text("NovariumAI ще го прочете")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="search">
        <i class="fa-solid fa-globe" aria-hidden="true"></i>
        <span>${text("Търси в интернет")}<small>${text("Актуален отговор с източници")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="meeting">
        <i class="fa-solid fa-microphone-lines" aria-hidden="true"></i>
        <span>${text("Запис от среща")}<small>${text("Обобщение, решения и задачи")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="draw">
        <i class="fa-solid fa-palette" aria-hidden="true"></i>
        <span>${text("Нарисувай картинка")}<small>${text("От описанието в полето")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="video">
        <i class="fa-solid fa-film" aria-hidden="true"></i>
        <span>${text("Направи видео")}<small>${text("Рекламен клип до 10 секунди, със звук")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="knowledge">
        <i class="fa-solid fa-folder-open" aria-hidden="true"></i>
        <span>${text("Моите файлове")}<small>${text("AI търси в тях при всеки въпрос")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="models" aria-expanded="false">
        <i class="fa-solid fa-scale-unbalanced" aria-hidden="true"></i>
        <span>${text("Сравни модели")}<small>${text("Няколко AI на един въпрос")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="council" class="plus-sub" hidden>
        <i class="fa-solid fa-people-group" aria-hidden="true"></i>
        <span>${text("Съвет от модели")}<small>${text("Питай няколко AI и сравни")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="compare" class="plus-sub" hidden>
        <i class="fa-solid fa-eye-slash" aria-hidden="true"></i>
        <span>${text("Сляпо сравнение")}<small>${text("Два модела, ти избираш по-добрия")}</small></span>
      </button>
      <hr class="plus-divider" />
      <button type="button" role="menuitem" data-plus="find">
        <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
        <span>${text("Търси в чата")}<small>${text("Намери дума в текущия разговор")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="share">
        <i class="fa-solid fa-link" aria-hidden="true"></i>
        <span>${text("Сподели разговора")}<small>${text("Временен линк за споделяне")}</small></span>
      </button>
      <button type="button" role="menuitem" data-plus="export">
        <i class="fa-solid fa-download" aria-hidden="true"></i>
        <span>${text("Изтегли разговора")}<small>${text("Запази като файл")}</small></span>
      </button>`;
    composer.prepend(menu);

    const chip = document.createElement("div");
    chip.className = "council-chip";
    chip.hidden = true;
    chip.innerHTML = `<i class="fa-solid fa-people-group" aria-hidden="true"></i><span></span>
      <button type="button" aria-label="${text("Изключи Съвета")}">✕</button>`;
    composer.prepend(chip);

    const showModels = (open) => {
      for (const sub of menu.querySelectorAll(".plus-sub")) sub.hidden = !open;
      menu.querySelector('[data-plus="models"]')?.setAttribute("aria-expanded", String(open));
    };
    const close = () => {
      menu.hidden = true;
      showModels(false);
      attach.setAttribute("aria-expanded", "false");
    };
    const syncChip = () => {
      const on = council?.getAttribute("aria-pressed") === "true";
      const names = [...document.querySelectorAll('input[name="councilProvider"]:checked')]
        .map((input) => input.parentElement?.textContent.trim())
        .filter(Boolean);
      chip.hidden = !on;
      chip.querySelector("span").textContent = `${text("Съвет")}: ${names.join(", ") || "—"}`;
    };

    // Runs before the original handler, which opened the file picker.
    document.addEventListener(
      "click",
      (event) => {
        if (event.target.closest?.("#attachBtn")) {
          event.preventDefault();
          event.stopPropagation();
          menu.hidden = !menu.hidden;
          attach.setAttribute("aria-expanded", String(!menu.hidden));
          return;
        }
        if (!event.target.closest?.(".plus-menu")) close();
      },
      true,
    );
    // One handler for the "+" menu and the "Моят аватар" side group.
    const run = (key) => {
      if (key === "file") $("imageInput")?.click();
      if (key === "council") council?.click();
      if (key === "search") {
        document.dispatchEvent(new CustomEvent("novarium:web-search"));
      }
      if (key === "google") $("googleDriveBtn")?.click();
      if (key === "meeting") {
        document.dispatchEvent(new CustomEvent("novarium:meeting"));
      }
      if (key === "draw") {
        document.dispatchEvent(new CustomEvent("novarium:draw-image"));
      }
      if (key === "video") {
        document.dispatchEvent(new CustomEvent("novarium:make-video"));
      }
      if (key === "day") {
        document.dispatchEvent(new CustomEvent("novarium:daily-plan"));
      }
      if (key === "week") {
        document.dispatchEvent(new CustomEvent("novarium:weekly-plan"));
      }
      if (key === "todos") {
        document.dispatchEvent(new CustomEvent("novarium:todos"));
      }
      if (key === "addons") {
        document.dispatchEvent(new CustomEvent("novarium:addons"));
      }
      if (key === "link") {
        document.dispatchEvent(new CustomEvent("novarium:avatar-link"));
      }
      if (key === "causes") {
        document.dispatchEvent(new CustomEvent("novarium:causes"));
      }
      if (key === "community") {
        document.dispatchEvent(new CustomEvent("novarium:community"));
      }
      if (key === "routines") {
        document.dispatchEvent(new CustomEvent("novarium:routines"));
      }
      if (key === "avatar") {
        document.dispatchEvent(new CustomEvent("novarium:avatar-profile"));
      }
      if (key === "knowledge") {
        document.dispatchEvent(new CustomEvent("novarium:knowledge-files"));
      }
      if (key === "compare") {
        document.dispatchEvent(new CustomEvent("novarium:blind-compare"));
      }
      if (key === "assistant") {
        document.dispatchEvent(new CustomEvent("novarium:pick-assistant"));
      }
      if (key === "find") $("conversationFindBtn")?.click();
      if (key === "share") $("conversationShareBtn")?.click();
      if (key === "export") $("conversationExportBtn")?.click();
      setTimeout(syncChip, 0);
    };
    menu.addEventListener("click", (event) => {
      const item = event.target.closest("[data-plus]");
      if (!item) return;
      if (item.dataset.plus === "models") {
        showModels(menu.querySelector(".plus-sub")?.hidden ?? false);
        return;
      }
      close();
      run(item.dataset.plus);
    });

    // "Моят аватар": compact collapsible group in the side menu, matching "Още".
    const nav = document.querySelector(".sidebar-nav");
    if (nav) {
      const mine = document.createElement("details");
      mine.className = "mine-group sidebar-group";
      mine.setAttribute("role", "group");
      mine.setAttribute("aria-label", text("Моят аватар"));
      mine.innerHTML = `
        <summary><i class="fa-solid fa-user-astronaut" aria-hidden="true"></i><span>${text("Моят аватар")}</span></summary>
        <button type="button" data-plus="avatar">
          <i class="fa-solid fa-user-astronaut" aria-hidden="true"></i><span>${text("Кой съм аз")}</span>
        </button>
        <button type="button" data-plus="day">
          <i class="fa-solid fa-sun" aria-hidden="true"></i><span>${text("Моят ден")}</span>
        </button>
        <button type="button" data-plus="week">
          <i class="fa-solid fa-calendar-week" aria-hidden="true"></i><span>${text("Моята седмица")}</span>
        </button>
        <button type="button" data-plus="todos">
          <i class="fa-solid fa-list-check" aria-hidden="true"></i><span>${text("Моите задачи")}</span>
        </button>
        <button type="button" data-plus="link">
          <i class="fa-solid fa-link" aria-hidden="true"></i><span>${text("Питай моя аватар")}</span>
        </button>
        <button type="button" data-plus="google">
          <i class="fa-brands fa-google" aria-hidden="true"></i><span>${text("Моят Google")}</span>
        </button>
        <button type="button" data-plus="addons">
          <i class="fa-solid fa-puzzle-piece" aria-hidden="true"></i><span>${text("Добавки")}</span>
        </button>
        <button type="button" data-plus="causes">
          <i class="fa-solid fa-hand-holding-heart" aria-hidden="true"></i><span>${text("Каузи")}</span>
        </button>
        <button type="button" data-plus="community">
          <i class="fa-solid fa-users" aria-hidden="true"></i><span>${text("Общност")}</span>
        </button>
        <button type="button" data-plus="routines">
          <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i><span>${text("Рутини")}</span>
        </button>`;
      if (globalThis.NovariumAvatarPreview) {
        mine.querySelector('[data-plus="link"]')?.remove();
        mine.querySelector('[data-plus="todos"]')?.remove();
      }
      // "Памет" (what the avatar remembers) belongs here too.
      const memory = $("memoryBtn");
      if (memory) mine.appendChild(memory);
      const pluginsBtn = $("pluginsMenuBtn");
      pluginsBtn?.addEventListener("click", (event) => {
        event.stopPropagation();
        if ($("sidebar")?.classList.contains("mobile-visible")) $("mobileMenuBtn")?.click();
        if (globalThis.NovariumAvatarPreview) $("toolsBtn")?.click();
        else document.dispatchEvent(new CustomEvent("novarium:pick-assistant"));
      });
      const inbox = $("inboxBtn");
      const anchorNav = pluginsBtn || $("projectsMenuBtn") || inbox;
      if (anchorNav) anchorNav.after(mine);
      else nav.prepend(mine);
      // "Свържи AI" is for linking other AI apps; it goes under "Още".
      const more = nav.querySelector(".sidebar-group");
      const connections = $("connectionsBtn");
      if (more && connections) {
        connections.classList.remove("sidebar-primary");
        more.querySelector("summary")?.after(connections);
      }
      mine.addEventListener("click", (event) => {
        const item = event.target.closest("[data-plus]");
        if (!item) return;
        // On a phone the side menu covers the chat; close it first.
        if ($("sidebar")?.classList.contains("mobile-visible")) $("mobileMenuBtn")?.click();
        run(item.dataset.plus);
      });
    }
    chip.querySelector("button").addEventListener("click", () => {
      if (council?.getAttribute("aria-pressed") === "true") council.click();
      syncChip();
    });
    document.addEventListener("change", (event) => {
      if (event.target?.name === "councilProvider") syncChip();
    });
    if (council) new MutationObserver(syncChip).observe(council, { attributes: true });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }

  // Start card "Моят ден" opens the real daily plan.
  $("quickStart")?.addEventListener("click", (event) => {
    if (event.target.closest?.('[data-start-action="day"]')) {
      document.dispatchEvent(new CustomEvent("novarium:daily-plan"));
    }
  });

  // An ordinary account has no Chat/Work switch, so it never stays in Work
  // mode left over from before.
  const plainChatForMembers = () => {
    const body = document.body;
    if (body.dataset.userRole === "member" && body.dataset.interactionMode === "work") {
      $("chatModeBtn")?.click();
    }
  };
  new MutationObserver(plainChatForMembers).observe(document.body, {
    attributes: true,
    attributeFilter: ["data-user-role", "data-interaction-mode"],
  });
  plainChatForMembers();

  // Greeting with the person's name above the suggestions.
  const greeting = $("quickStartGreeting");
  const name = $("profileName");
  const greet = () => {
    if (!greeting) return;
    const first = (name?.textContent || "").trim().split(/\s+/u)[0];
    greeting.textContent =
      first && !/Проверка|NovariumAI/u.test(first)
        ? `${text("С какво да започнем")}, ${first}?`
        : text("С какво да започнем?");
  };
  greet();
  if (name) new MutationObserver(greet).observe(name, { childList: true, characterData: true, subtree: true });
})();

(() => {
  // Model picker in the header, like "ChatGPT 5 ▾" or "Claude Sonnet ▾".
  // The choice is remembered on this device and sent with each chat message;
  // Work mode keeps using its agent's model.
  const STORAGE_KEY = "novariumChatModel";
  const button = document.getElementById("modelPickerBtn");
  const label = document.getElementById("modelPickerLabel");
  const menu = document.getElementById("modelPickerMenu");
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  let choices = [];
  let current = "auto";
  try {
    current = localStorage.getItem(STORAGE_KEY) || "auto";
  } catch {
    // storage can be unavailable (private mode); the default is fine
  }
  globalThis.SynchronUi = {
    ...(globalThis.SynchronUi || {}),
    chatModel: () => current,
    chatModels: () => choices.slice(),
  };
  if (!button || !label || !menu) return;

  // "Работа" has its own models: the active work agent's. The same button
  // shows them while the mode is "Работа", so each mode lists only its own.
  let workChoices = [];
  const work = () => globalThis.SynchronWorkMode;
  const inWork = () => document.body.dataset.interactionMode === "work" && Boolean(work()?.setAgentModel);
  const render = () => {
    if (inWork()) return renderWork();
    button.dataset.pickerMode = "chat";
    const chosen = choices.find((choice) => choice.id === current) || choices[0];
    label.textContent = chosen
      ? chosen.id === "auto"
        ? text("Автоматичен")
        : chosen.label
      : "NovariumAI";
    // On a phone the button is a circle: its name shows on hover.
    button.title = `${text("Модел")}: ${label.textContent}`;
    menu.replaceChildren(
      ...choices.map((choice) => {
        const item = document.createElement("button");
        item.type = "button";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", String(choice.id === current));
        item.disabled = choice.available === false;
        item.innerHTML = `<span><strong></strong><small></small></span><i class="fa-solid fa-check" aria-hidden="true"></i>`;
        item.querySelector("strong").textContent = text(choice.label);
        item.querySelector("small").textContent =
          choice.available === false ? text("Не е свързан") : text(choice.hint || "");
        item.addEventListener("click", () => {
          current = choice.id;
          try {
            localStorage.setItem(STORAGE_KEY, current);
          } catch {
            // remembered for this visit only
          }
          close();
          render();
        });
        return item;
      }),
    );
  };
  function renderWork() {
    button.dataset.pickerMode = "work";
    const currentWork = work().agentModel();
    const chosen = workChoices.find((choice) => choice.id === currentWork) || workChoices[0];
    label.textContent = chosen ? (chosen.id === "auto" ? text("Автоматичен") : chosen.label) : "NovariumAI";
    button.title = `${text("Модел")}: ${label.textContent}`;
    const title = document.createElement("p");
    title.className = "model-picker-group";
    title.textContent = `${text("Модели за работа")}${work().agentName() ? ` · ${work().agentName()}` : ""}`;
    menu.replaceChildren(
      title,
      ...workChoices.map((choice) => {
        const item = document.createElement("button");
        item.type = "button";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", String(choice.id === currentWork));
        item.disabled = choice.available === false;
        item.innerHTML = `<span><strong></strong><small></small></span><i class="fa-solid fa-check" aria-hidden="true"></i>`;
        item.querySelector("strong").textContent = text(choice.label);
        item.querySelector("small").textContent =
          choice.available === false ? text("Не е свързан") : text(choice.hint || "");
        item.addEventListener("click", () => {
          work().setAgentModel(choice.id);
          close();
          render();
        });
        return item;
      }),
    );
  }
  document.addEventListener("novarium:mode-changed", () => render());
  const close = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
    button.setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", (event) => {
    if (!menu.contains(event.target)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  fetch("/chat/models", { credentials: "same-origin" })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      choices = Array.isArray(data?.items) ? data.items : [];
      if (!choices.some((choice) => choice.id === current && choice.available !== false)) current = "auto";
      render();
    })
    .catch(() => render());
  fetch("/chat/work-models", { credentials: "same-origin" })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      workChoices = Array.isArray(data?.items) ? data.items : [];
      render();
    })
    .catch(() => {});
})();

(() => {
  // Keep the model and plugin/specialist pickers down in the composer next to
  // "+" on both desktop and mobile, so the top bar stays completely quiet.
  const header = document.querySelector(".chat-toolbar");
  const inputArea = document.querySelector(".chat-input-area");
  if (!header || !inputArea) return;
  const slot = document.createElement("div");
  slot.className = "composer-pickers";
  inputArea.querySelector("#attachBtn")?.after(slot);
  const place = () => {
    const pickers = [
      document.querySelector(".model-title"),
      document.querySelector(".assistant-title"),
    ].filter(Boolean);
    for (const picker of pickers) if (picker.parentElement !== slot) slot.append(picker);
  };
  place();
  // The specialist picker is added by another script; place it when it lands.
  new MutationObserver(place).observe(header, { childList: true });
  new MutationObserver(place).observe(inputArea, { childList: true });
})();
