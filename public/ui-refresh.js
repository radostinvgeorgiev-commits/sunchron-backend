(() => {
  // Interface behaviours borrowed from the big multi-model apps. Each piece
  // reuses the existing buttons, so the original handlers keep working.
  const $ = (id) => document.getElementById(id);
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  // Keep the new-chat action in navigation; the composer is only for composing.
  const newChatBtn = $("newChatBtn");
  if (newChatBtn) {
    newChatBtn.title = text("Нов разговор");
    newChatBtn.setAttribute("aria-label", text("Нов разговор"));
  }
  $("mobileNewChatBtn")?.addEventListener("click", () => $("newChatBtn")?.click());

  // "+" keeps the everyday creation actions together.
  const attach = $("attachBtn");
  const composer = attach?.closest(".composer-wrap");
  const council = $("councilModeBtn");
  if (attach && composer) {
    const menu = document.createElement("div");
    menu.className = "plus-menu";
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    // Everyday actions only; removed shortcuts are not duplicated here.
    menu.innerHTML = `
      <button type="button" role="menuitem" data-plus="file">
        <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
        <span>${text("Прикачи файл или снимка")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="task">
        <i class="fa-solid fa-list-check" aria-hidden="true"></i>
        <span>${text("Нова работна задача")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="reminder">
        <i class="fa-regular fa-bell" aria-hidden="true"></i>
        <span>${text("Напомняне")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="compare-documents">
        <i class="fa-solid fa-file-circle-check" aria-hidden="true"></i>
        <span>${text("Сравни документи")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="draft">
        <i class="fa-regular fa-pen-to-square" aria-hidden="true"></i>
        <span>${text("Чернова")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="draw">
        <i class="fa-solid fa-image" aria-hidden="true"></i>
        <span>${text("Генерирай снимка")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="video">
        <i class="fa-solid fa-film" aria-hidden="true"></i>
        <span>${text("Генерирай видео")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="meeting">
        <i class="fa-solid fa-microphone-lines" aria-hidden="true"></i>
        <span>${text("Качи запис от среща")}</span>
      </button>
      <button type="button" role="menuitem" data-plus="open-panel">
        <i class="fa-solid fa-table-columns" aria-hidden="true"></i>
        <span>${text("Отвори в десния панел")}</span>
      </button>`;
    composer.prepend(menu);

    const chip = document.createElement("div");
    chip.className = "council-chip";
    chip.hidden = true;
    chip.innerHTML = `<i class="fa-solid fa-people-group" aria-hidden="true"></i><span></span>
      <button type="button" aria-label="${text("Изключи Оркестъра")}">✕</button>`;
    composer.prepend(chip);
    const providerPicker = $("councilProviderPicker");
    if (providerPicker) {
      composer.insertBefore(providerPicker, chip);
      const blind = document.createElement("button");
      blind.type = "button";
      blind.id = "councilBlindCompareBtn";
      blind.textContent = text("Сляпо сравнение");
      blind.addEventListener("click", () => {
        const input = $("chatInput");
        const draft = input?.value.trim();
        if (!draft) { input?.focus(); return; }
        if (!globalThis.confirm(`${text("Сляпо сравнение")}?
${text("Два AI модела; единиците зависят от избраните модели.")}

${draft}`)) return;
        council.click();
        document.dispatchEvent(new CustomEvent("novarium:blind-compare"));
      });
      providerPicker.append(blind);
    }

    const close = () => {
      menu.hidden = true;
      attach.setAttribute("aria-expanded", "false");
    };
    const syncChip = () => {
      const on = council?.getAttribute("aria-pressed") === "true";
      const names = [...document.querySelectorAll('input[name="councilProvider"]:checked')]
        .map((input) => input.parentElement?.textContent.trim())
        .filter(Boolean);
      chip.hidden = !on;
      chip.querySelector("span").textContent = `${text("Оркестър")}: ${names.length} · ${text("до 6 единици")}`;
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
    // Route menus and chat shortcuts to the same actions.
    const run = (key) => {
      if (key === "file") $("imageInput")?.click();
      if (key === "task") globalThis.SynchronTaskJournal?.openTask();
      if (key === "reminder") globalThis.SynchronTaskJournal?.openReminder();
      if (key === "compare-documents") {
        const input = $("chatInput");
        if (input) {
          input.value = text("Сравни този документ с другия и посочи разликите.");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        }
        $("imageInput")?.click();
      }
      if (key === "draft") {
        const input = $("chatInput");
        if (input) {
          input.value = text("Помогни ми да подготвя чернова.");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        }
      }
      if (key === "draw") {
        document.dispatchEvent(new CustomEvent("novarium:draw-image"));
      }
      if (key === "video") {
        document.dispatchEvent(new CustomEvent("novarium:make-video"));
      }
      if (key === "day") document.dispatchEvent(new CustomEvent("novarium:daily-plan"));
      if (key === "week") document.dispatchEvent(new CustomEvent("novarium:weekly-plan"));
      if (key === "todos") document.dispatchEvent(new CustomEvent("novarium:todos"));
      if (key === "projects" || key === "connections") {
        Promise.resolve(globalThis.NovariumV2?.openSheet?.(key)).catch(() => {
          const status = document.getElementById("nvNavigationStatus");
          if (status) status.textContent = text("Разделът не се зареди. Опитай отново.");
        });
      }
      if (key === "google") $("googleDriveBtn")?.click();
      if (key === "addons") document.dispatchEvent(new CustomEvent("novarium:addons"));
      if (key === "causes") document.dispatchEvent(new CustomEvent("novarium:causes"));
      if (key === "community") document.dispatchEvent(new CustomEvent("novarium:community"));
      if (key === "dm") document.dispatchEvent(new CustomEvent("novarium:dm"));
      if (key === "avatar") document.dispatchEvent(new CustomEvent("novarium:avatar-profile"));
      if (key === "knowledge") document.dispatchEvent(new CustomEvent("novarium:knowledge-files"));
      if (key === "compare") document.dispatchEvent(new CustomEvent("novarium:blind-compare"));
      if (key === "assistant") document.dispatchEvent(new CustomEvent("novarium:pick-assistant"));
      if (key === "meeting") document.dispatchEvent(new CustomEvent("novarium:meeting"));
      if (key === "search") document.dispatchEvent(new CustomEvent("novarium:web-search"));
      if (key === "find") $("conversationFindBtn")?.click();
      if (key === "share") $("conversationShareBtn")?.click();
      if (key === "export") $("conversationExportBtn")?.click();
      if (key === "open-panel") globalThis.NovariumWorkspace?.open();
      setTimeout(syncChip, 0);
    };
    menu.addEventListener("click", (event) => {
      const item = event.target.closest("[data-plus]");
      if (!item) return;
      close();
      run(item.dataset.plus);
    });

    // Exact navigation phrases preserve access without resurrecting buttons
    // in another menu. Other messages are handled by the avatar as usual.
    const chatShortcuts = [
      ["Моят ден", "day"],
      ["Моята седмица", "week"],
      ["Моите задачи", "todos"],
      ["Отвори проектите", "projects"],
      ["Отвори свързаните приложения", "connections"],
      ["Моят Google", "google"],
      ["Добавки", "addons"],
      ["Отвори общността", "community"],
      ["Отвори чата с хора", "dm"],
      ["Отвори профила на аватара", "avatar"],
    ];
    document.addEventListener("novarium:chat-shortcut", (event) => {
      const phrase = event.detail.toLowerCase().replace(/[.!]$/u, "").trim();
      const [, match] = chatShortcuts.find(([label]) =>
        phrase === label.toLowerCase() || phrase === text(label).toLowerCase(),
      ) ?? [];
      if (!match) return;
      if (["projects", "connections"].includes(match) && !globalThis.NovariumV2?.openSheet) return;
      event.preventDefault();
      run(match);
    });

    // Keep the causes entry in its navigation group.
    const more = $("sidebarMore");
    const causesGroup = $("module-store-causes");
    if (causesGroup) {
      causesGroup.insertAdjacentHTML("beforeend", `
        <button type="button" data-plus="causes">
          <i class="fa-solid fa-hand-holding-heart" aria-hidden="true"></i><span>${text("Каузи")}</span>
        </button>`);
    }
    if (more) {
      more.addEventListener("click", (event) => {
        const item = event.target.closest("[data-plus]");
        if (!item) return;
        if ($("sidebar")?.classList.contains("mobile-visible")) $("mobileMenuBtn")?.click();
        run(item.dataset.plus);
      });
    }
    $("sidebarPluginsBtn")?.addEventListener("click", () => {
      document.dispatchEvent(new CustomEvent("novarium:addons"));
    });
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
  const council = document.getElementById("councilModeBtn");
  const menu = document.getElementById("modelPickerMenu");
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  let choices = [];
  let current = "auto";
  let catalogGeneration = 0;
  try {
    current = localStorage.getItem(STORAGE_KEY) || "auto";
  } catch {
    // storage can be unavailable (private mode); the default is fine
  }
  let preferred = current;
  globalThis.SynchronUi = {
    ...(globalThis.SynchronUi || {}),
    chatModel: () => current,
    chatModels: () => choices.slice(),
  };
  if (!button || !label || !menu) return;

  // A fixed menu inside the composer inherits its containing block/stacking
  // context on mobile Safari. Portal only this popover, keeping its ARIA link.
  document.body.append(menu);
  menu.classList.add("model-picker-floating");
  button.setAttribute("aria-controls", menu.id);
  const placeMenu = () => {
    if (menu.hidden) return;
    const viewport = globalThis.visualViewport;
    const width = viewport?.width || globalThis.innerWidth;
    const height = viewport?.height || globalThis.innerHeight;
    const x = viewport?.offsetLeft || 0;
    const y = viewport?.offsetTop || 0;
    const safe = getComputedStyle(menu);
    const inset = (side) => Number.parseFloat(safe.getPropertyValue(`--model-safe-${side}`)) || 0;
    const leftBound = x + inset("left") + 8;
    const rightBound = x + width - inset("right") - 8;
    const anchor = button.getBoundingClientRect();
    const headerBottom = Math.max(y, ...["brandAccountBar", "nvChatActions"].map(id => {
      const el = document.getElementById(id);
      if (!el || !el.getClientRects().length) return y;
      const rect = el.getBoundingClientRect();
      return rect.top < anchor.top && rect.bottom < anchor.top ? rect.bottom : y;
    }));
    const topBound = Math.max(y + inset("top"), headerBottom) + 8;
    const bottomBound = y + height - inset("bottom") - 8;
    const above = Math.max(0, Math.min(bottomBound, anchor.top - 8) - topBound);
    const below = Math.max(0, bottomBound - Math.max(topBound, anchor.bottom + 8));
    const opensAbove = above >= below;
    const available = opensAbove ? above : below;
    const menuWidth = Math.max(0, Math.min(320, rightBound - leftBound));
    menu.style.width = `${menuWidth}px`;
    menu.style.maxHeight = `${available}px`;
    menu.style.left = `${Math.max(leftBound, Math.min(anchor.left, rightBound - menuWidth))}px`;
    const menuHeight = Math.min(menu.getBoundingClientRect().height, available);
    menu.style.top = `${opensAbove ? Math.max(topBound, Math.min(bottomBound, anchor.top - 8) - menuHeight) : Math.max(topBound, anchor.bottom + 8)}px`;
  };
  globalThis.visualViewport?.addEventListener("resize", placeMenu);
  globalThis.visualViewport?.addEventListener("scroll", placeMenu);
  globalThis.addEventListener("resize", placeMenu);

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
      : text("Автоматичен");
    // On a phone the button is a circle: its name shows on hover.
    button.title = `${text("Модел")}: ${label.textContent}`;
    button.setAttribute("aria-label", button.title);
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
          preferred = current = choice.id;
          try {
            localStorage.setItem(STORAGE_KEY, current);
          } catch {
            // remembered for this visit only
          }
          close();
          render();
          button.focus({ preventScroll: true });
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
    button.setAttribute("aria-label", button.title);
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
          button.focus({ preventScroll: true });
        });
        return item;
      }),
    );
  }
  const close = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  document.addEventListener("novarium:mode-changed", () => { close(); render(); });
  document.addEventListener("novarium:signed-in", () => {
    close();
    // Password sign-in does not reload the page; the initial anonymous GET
    // may have returned 401. Never let a late anonymous response win.
    if (!choices.length || !workChoices.length) refreshCatalogs();
  });
  const shell = document.getElementById("appShell");
  if (shell) new MutationObserver(() => {
    if (!shell.hidden) return;
    catalogGeneration += 1;
    choices = [];
    workChoices = [];
    close();
    render();
  }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  const menuItems = () => [...menu.querySelectorAll('button[role="menuitemradio"]:not([disabled])')];
  const focusItem = (item) => {
    if (!item) return;
    item.focus({ preventScroll: true });
    const itemRect = item.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    if (itemRect.top < menuRect.top) menu.scrollTop -= menuRect.top - itemRect.top;
    else if (itemRect.bottom > menuRect.bottom) menu.scrollTop += itemRect.bottom - menuRect.bottom;
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
    button.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) {
      menu.scrollTop = 0;
      placeMenu();
      focusItem(menuItems().find(item => item.getAttribute("aria-checked") === "true") || menuItems()[0]);
    }
  });
  document.addEventListener("click", (event) => {
    if (!menu.contains(event.target)) close();
  });
  document.addEventListener("focusin", (event) => {
    if (!menu.hidden && event.target !== button && !menu.contains(event.target)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      close();
      button.focus({ preventScroll: true });
    }
  });
  menu.addEventListener("keydown", (event) => {
    const items = menuItems();
    const currentIndex = items.indexOf(document.activeElement);
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || !items.length) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    focusItem(items[next]);
  });

  council?.addEventListener("click", close);
  render();
  function refreshCatalogs() {
    const generation = ++catalogGeneration;
    const load = (path, apply) => fetch(path, { credentials: "same-origin" })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (generation !== catalogGeneration || !Array.isArray(data?.items)) return;
        apply(data.items);
        render();
        placeMenu();
      }).catch(() => {});
    load("/chat/models", items => {
      choices = items;
      // Do not silently select another explicit provider or overwrite the
      // saved choice. Try it again if a later catalog makes it available.
      current = preferred === "auto" || choices.some(choice => choice.id === preferred && choice.available !== false) ? preferred : "auto";
    });
    load("/chat/work-models", items => { workChoices = items; });
  }
  refreshCatalogs();
})();

(() => {
  // Keep unified composer actions in one row; account menu lives under the logo.
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  const header = document.querySelector(".chat-toolbar");
  const inputArea = document.querySelector(".chat-input-area");
  if (!header || !inputArea) return;
  const chatOptions = document.getElementById("chatOptions");
  const slot = document.createElement("div");
  slot.className = "composer-pickers";
  inputArea.querySelector("#attachBtn")?.after(slot);

  const makeComposerBtn = (id, label, iconClass, onClick) => {
    let btn = document.getElementById(id);
    if (!btn) {
      btn = document.createElement("button");
      btn.id = id;
      btn.type = "button";
      btn.className = "composer-bar-btn";
      btn.title = text(label);
      btn.setAttribute("aria-label", text(label));
      const icon = document.createElement("i");
      icon.className = `fa-solid ${iconClass}`;
      icon.setAttribute("aria-hidden", "true");
      const span = document.createElement("span");
      span.textContent = text(label);
      btn.append(icon, span);
      btn.addEventListener("click", onClick);
    }
    return btn;
  };

  const pluginsBtn = makeComposerBtn("composerPluginsBtn", "Избери специалист", "fa-user-tie", () => {
    if (globalThis.NovariumV2?.openSheet) globalThis.NovariumV2.openSheet("specialists", { advisorOnly: true });
    else document.dispatchEvent(new CustomEvent("novarium:pick-assistant"));
  });

  // Personal task handoff from the avatar composer. This opens a chooser only;
  // no model selection, chat draft, provider call or execution is changed.
  const avatarTaskBtn = makeComposerBtn("composerAvatarTaskBtn", "Възложи задача", "fa-list-check", () => {
    globalThis.NovariumV2?.openSheet("specialists", { avatarTaskMode: true });
  });

  document.getElementById("profileToolsBtn")?.addEventListener("click", () => document.getElementById("toolsBtn")?.click());
  document.getElementById("profileConnectionsBtn")?.addEventListener("click", () => document.getElementById("connectionsBtn")?.click());
  // Top-left NovariumAI logo button that opens the account/settings menu
  // (Profile, Plans, Privacy, Theme, Senior mode, Logout + spend ring).
  const chatContainer = document.getElementById("chat-container");
  if (chatContainer && !document.getElementById("brandAccountBar")) {
    const bar = document.createElement("div");
    bar.id = "brandAccountBar";
    bar.className = "brand-account-bar";

    const logoBtn = document.createElement("button");
    logoBtn.id = "brandAccountBtn";
    logoBtn.type = "button";
    logoBtn.className = "brand-account-btn";
    logoBtn.setAttribute("aria-label", text("NovariumAI · Профил и настройки"));
    logoBtn.setAttribute("aria-haspopup", "menu");
    logoBtn.setAttribute("aria-expanded", "false");
    logoBtn.setAttribute("aria-controls", "brandAccountMenu");

    const logoImg = document.createElement("img");
    logoImg.src = "/novariumai-mark.png";
    logoImg.alt = "";
    const logoText = document.createElement("span");
    logoText.className = "brand-account-text";
    const logoTitle = document.createElement("strong");
    logoTitle.textContent = "NovariumAI";
    const logoSub = document.createElement("small");
    logoSub.textContent = text("Личен AI аватар");
    logoText.append(logoTitle, logoSub);
    logoBtn.append(logoImg, logoText);

    const dropdown = document.createElement("div");
    dropdown.id = "brandAccountMenu";
    dropdown.className = "brand-account-menu";
    dropdown.hidden = true;

    const closeDropdown = () => {
      dropdown.hidden = true;
      logoBtn.setAttribute("aria-expanded", "false");
    };

    logoBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = dropdown.hidden;
      if (willOpen) {
        const profileActions = document.getElementById("profileActions");
        if (profileActions) {
          profileActions.hidden = false;
          if (profileActions.parentElement !== dropdown) {
            dropdown.append(profileActions);
          }
        }
        dropdown.hidden = false;
        logoBtn.setAttribute("aria-expanded", "true");
      } else {
        closeDropdown();
      }
    });

    dropdown.addEventListener("click", (event) => {
      event.stopPropagation();
      if (event.target.closest("button, a")) {
        if (!event.target.closest("#themeSwitcher")) closeDropdown();
      }
    });
    document.addEventListener("click", (event) => {
      if (!dropdown.hidden && !bar.contains(event.target) && !dropdown.contains(event.target)) {
        closeDropdown();
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !dropdown.hidden) closeDropdown();
    });

    bar.append(logoBtn);
    if (chatOptions) bar.append(chatOptions);
    document.body.append(dropdown);
    chatContainer.prepend(bar);
  }

  const placeNavigationControls = () => {
    const assistant = document.querySelector(".assistant-title");
    const workMode = document.getElementById("workModeToolbarBtn");
    const avatarGroup = document.getElementById("module-avatar-specialists");
    const projectGroup = document.getElementById("module-projects-code-terminal");
    if (assistant && avatarGroup && !avatarGroup.contains(assistant)) avatarGroup.append(assistant);
    if (workMode && projectGroup && !projectGroup.contains(workMode)) projectGroup.append(workMode);
    const spendRing = document.getElementById("aiSpendRing");
    const profileActions = document.getElementById("profileActions");
    if (spendRing && profileActions && !profileActions.contains(spendRing)) profileActions.prepend(spendRing);
  };
  const place = () => {
    const pickers = [
      document.querySelector(".model-title"),
      pluginsBtn,
      avatarTaskBtn,
      document.getElementById("councilModeBtn"),
    ].filter(Boolean);
    for (const [index, picker] of pickers.entries()) {
      if (slot.children[index] !== picker) slot.insertBefore(picker, slot.children[index] || null);
    }
    placeNavigationControls();
  };
  place();
  // Specialist and usage controls can be created by later scripts.
  new MutationObserver(place).observe(header, { childList: true });
  new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
})();
