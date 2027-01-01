(() => {
  // v1 was device-wide. Never read or migrate those unassigned records into
  // a signed-in account; they remain intact for explicit recovery later.
  const STORAGE_PREFIX = "synchronTaskJournalV2:";
  let storageKey = "";
  let roadmapVersionKey = "";
  let identityRevision = 0;
  const ROADMAP_VERSION = 4;
  const CURRENT_NEXT_TASK_ID = "novarium-current-next-step";
  const STATUS_ORDER = ["now", "waiting", "done"];
  const STATUS_META = Object.freeze({
    now: {
      label: "Следва",
      description: "Работим по тези задачи",
      icon: "fa-solid fa-bolt",
    },
    waiting: {
      label: "Чакам",
      description: "Следващи или блокирани задачи",
      icon: "fa-regular fa-clock",
    },
    done: {
      label: "Готово",
      description: "Проверени и приключени задачи",
      icon: "fa-solid fa-check",
    },
  });

  const DEFAULT_TASKS = Object.freeze([
    {
      id: "autonomous-delivery",
      title: "Автономно безопасно развитие",
      detail:
        "NovariumAI работи чрез отделен клон, тестове, PR, CI и точна production проверка.",
      status: "now",
      priority: "Текущ режим",
    },
    {
      id: "agent-consistency",
      title: "Краен owner тест на свързаните услуги",
      detail:
        "ChatGPT MCP, GitHub и Google чакат проверка през активна owner сесия, без заобикаляне на входа.",
      status: "waiting",
      priority: "Изисква owner вход",
    },
    {
      id: "memory-real-data",
      title: "Постоянна памет и изолиран acceptance тест",
      detail:
        "Production проверката минава 9 от 9 стъпки, пази изолацията и оставя реалната памет непроменена.",
      status: "done",
      priority: "Проверено",
    },
    {
      id: "tester-registration",
      title: "Регистрация и вход с изолиран тестов профил",
      detail:
        "Следващата безопасна проверка е реална регистрация, вход и отделно потребителско пространство без достъп до owner данните.",
      status: "now",
      priority: "Следваща проверка",
    },
    {
      id: "avatar-profile",
      title: "Личен AI аватар и контекст",
      detail:
        "Интерфейсът използва профил, проектен контекст, контролираната памет и български гласов вход/изход.",
      status: "done",
      priority: "Проверено",
    },
    {
      id: "first-integration",
      title: "Реални интеграции през Capability Engine",
      detail:
        "GitHub, Google, потребителските профили, инфраструктурата, web search и MCP имат изпълними защитени пътища.",
      status: "done",
      priority: "Проверено",
    },
    {
      id: "site-chat-core",
      title: "Сайт, AI разговор и постоянна памет",
      detail:
        "Живият чат използва AI ядрото, а състоянието на паметта е проверено.",
      status: "done",
      priority: "Завършено",
    },
    {
      id: "accessible-font",
      title: "Регулируем едър шрифт",
      detail: "Размерът се управлява с – / + и се запазва автоматично.",
      status: "done",
      priority: "Завършено",
    },
    {
      id: "github-bridge",
      title: "GitHub read, PR, CI и production delivery",
      detail:
        "Промените минават през точен Git tree, независими тестове и production smoke.",
      status: "done",
      priority: "Завършено",
    },
    {
      id: "calendar-reminders",
      title: "Защитени Google Calendar напомняния",
      detail:
        "Напомнянето се подготвя в точен формат и се записва само след еднократно потвърждение.",
      status: "done",
      priority: "Завършено",
    },
  ]);
  const MANAGED_TASK_IDS = new Set(DEFAULT_TASKS.map((task) => task.id));

  const button = document.getElementById("focusBtn");
  const drawer = document.getElementById("dataDrawer");
  const backdrop = document.getElementById("drawerBackdrop");
  const title = document.getElementById("dataDrawerTitle");
  const body = document.getElementById("dataDrawerBody");
  const sidebar = document.getElementById("sidebar");
  if (!button || !drawer || !backdrop || !title || !body || !sidebar) return;

  let tasks = [];
  let reminders = [];
  let remoteError = "";
  let pendingReminderFingerprint = "";
  let pendingReminderKey = "";

  function cloneDefaults() {
    return DEFAULT_TASKS.map((task) => ({ ...task }));
  }

  function persistTasks(nextTasks) {
    if (!storageKey) return;
    localStorage.setItem(storageKey, JSON.stringify(nextTasks));
    localStorage.setItem(roadmapVersionKey, String(ROADMAP_VERSION));
  }

  function migrateRoadmapTasks(storedTasks) {
    const personalTasks = storedTasks.filter(
      (task) => !MANAGED_TASK_IDS.has(task.id),
    );
    return ownerRoadmapVisible() ? [...personalTasks, ...cloneDefaults()] : storedTasks;
  }

  function loadTasks() {
    try {
      if (!storageKey) return [];
      const parsed = JSON.parse(localStorage.getItem(storageKey));
      if (!Array.isArray(parsed)) {
        const defaults = ownerRoadmapVisible() ? cloneDefaults() : [];
        persistTasks(defaults);
        return defaults;
      }
      const valid = parsed.filter(
        (task) =>
          task &&
          typeof task.id === "string" &&
          typeof task.title === "string" &&
          STATUS_ORDER.includes(task.status),
      );
      const storedVersion = Number(
        localStorage.getItem(roadmapVersionKey) || 0,
      );
      if (storedVersion < ROADMAP_VERSION) {
        const migrated = migrateRoadmapTasks(valid);
        persistTasks(migrated);
        return migrated;
      }
      return valid;
    } catch {
      return ownerRoadmapVisible() ? cloneDefaults() : [];
    }
  }

  function setIdentity(user) {
    const id = typeof user?.memoryOwnerId === "string" && user.memoryOwnerId
      ? user.memoryOwnerId : typeof user?.id === "string" ? user.id : "";
    const next = id ? `${STORAGE_PREFIX}${encodeURIComponent(id)}` : "";
    if (next === storageKey) return;
    identityRevision++;
    storageKey = next;
    roadmapVersionKey = next ? `${next}:roadmapVersion` : "";
    tasks = [];
    reminders = [];
    remoteError = "";
    pendingReminderFingerprint = "";
    pendingReminderKey = "";
    if (body.querySelector(".task-journal-summary")) {
      body.replaceChildren();
      drawer.hidden = true;
      backdrop.hidden = true;
    }
    if (storageKey) tasks = loadTasks();
  }

  function saveTasks() {
    persistTasks(tasks);
  }

  function cleanNextStep(value) {
    return typeof value === "string"
      ? value.replace(/\s+/gu, " ").trim().slice(0, 240)
      : "";
  }

  function setNextStep(value, options = {}) {
    if (!storageKey) return null;
    const nextStep = cleanNextStep(value);
    if (!nextStep) return null;

    const detail = cleanNextStep(options.detail);
    const task = {
      id: CURRENT_NEXT_TASK_ID,
      title: nextStep,
      detail:
        detail || "Текущата следваща стъпка от последния отговор на NovariumAI.",
      status: "now",
      priority: "Следва от NovariumAI",
      updatedAt: new Date().toISOString(),
    };
    tasks = [task, ...tasks.filter((item) => item.id !== CURRENT_NEXT_TASK_ID)];
    saveTasks();
    if (!drawer.hidden) renderJournal();
    return { ...task };
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function ownerRoadmapVisible() {
    return document.body.dataset.userRole === "owner" &&
      /^(?:(?:www\.)?cloudaicore\.com|localhost|127\.0\.0\.1|\[::1\])\.?$/iu.test(location.hostname);
  }
  function visibleTasks() {
    return ownerRoadmapVisible() ? tasks : tasks.filter(task => !MANAGED_TASK_IDS.has(task.id));
  }
  function taskCount(status) {
    return visibleTasks().filter((task) => task.status === status).length;
  }

  function nextStatus(status) {
    if (status === "now") return "waiting";
    if (status === "waiting") return "done";
    return "now";
  }

  function nextStatusLabel(status) {
    if (status === "now") return "Премести в „Чакам“";
    if (status === "waiting") return "Отбележи като готово";
    return "Върни в „Следва“";
  }

  function createTaskCard(task) {
    const card = createElement("article", `task-card task-${task.status}`);
    card.dataset.taskId = task.id;

    const content = createElement("div", "task-card-content");
    const meta = createElement(
      "span",
      "task-priority",
      task.priority || "Задача",
    );
    const heading = createElement("h4", "", task.title);
    const detail = createElement(
      "p",
      "",
      task.detail || "Без допълнително описание.",
    );
    content.append(meta, heading, detail);

    const actions = createElement("div", "task-card-actions");
    const moveButton = createElement(
      "button",
      "task-move-btn",
      nextStatusLabel(task.status),
    );
    moveButton.type = "button";
    moveButton.dataset.taskMove = task.id;
    actions.appendChild(moveButton);

    if (!DEFAULT_TASKS.some((item) => item.id === task.id)) {
      const removeButton = createElement(
        "button",
        "task-remove-btn",
        "Премахни",
      );
      removeButton.type = "button";
      removeButton.dataset.taskRemove = task.id;
      actions.appendChild(removeButton);
    }

    card.append(content, actions);
    return card;
  }

  function createColumn(status) {
    const meta = STATUS_META[status];
    const section = createElement(
      "section",
      `task-column task-column-${status}`,
    );
    section.dataset.taskColumn = status;

    const header = createElement("header", "task-column-header");
    const icon = createElement("span", "task-column-icon");
    icon.innerHTML = `<i class="${meta.icon}" aria-hidden="true"></i>`;
    const headingWrap = createElement("div");
    const heading = createElement("h3", "", meta.label);
    const description = createElement("p", "", meta.description);
    headingWrap.append(heading, description);
    const count = createElement(
      "span",
      "task-count",
      String(taskCount(status)),
    );
    count.setAttribute("aria-label", `${taskCount(status)} задачи`);
    header.append(icon, headingWrap, count);
    section.appendChild(header);

    const list = createElement("div", "task-list");
    const statusTasks = visibleTasks().filter((task) => task.status === status);
    if (!statusTasks.length) {
      list.appendChild(
        createElement("p", "task-empty", "В тази група няма задачи."),
      );
    } else {
      statusTasks.forEach((task) => list.appendChild(createTaskCard(task)));
    }
    section.appendChild(list);
    return section;
  }

  function renderJournal() {
    title.textContent = "Дневник на задачите";
    body.replaceChildren();

    const summary = createElement("section", "task-journal-summary");
    const summaryText = createElement("div");
    summaryText.append(
      createElement("span", "task-journal-kicker", "Текущ ред на работа"),
      createElement("h2", "", "Една ясна задача наведнъж"),
      createElement(
        "p",
        "",
        ownerRoadmapVisible() ? "Първо стабилен разговор и памет. После личен аватар и реални интеграции." : "Ръчните ти задачи се пазят на това устройство.",
      ),
    );
    const progress = createElement("div", "task-progress");
    progress.append(
      createElement("strong", "", `${taskCount("done")} готови`),
      createElement(
        "span",
        "",
        `${taskCount("now")} следват · ${taskCount("waiting")} чакат`,
      ),
    );
    summary.append(summaryText, progress);
    body.appendChild(summary);

    const form = createElement("form", "task-add-form");
    form.dataset.taskAddForm = "";
    const label = createElement("label", "", "Добави нова задача");
    label.htmlFor = "taskJournalInput";
    const row = createElement("div", "task-add-row");
    const input = createElement("input");
    input.id = "taskJournalInput";
    input.name = "task";
    input.type = "text";
    input.maxLength = 160;
    input.placeholder = "Напиши кратка и конкретна задача";
    input.autocomplete = "off";
    const addButton = createElement("button", "", "Добави в „Сега“");
    addButton.type = "submit";
    row.append(input, addButton);
    form.append(label, row);
    body.appendChild(form);

    const board = createElement("div", "task-board");
    STATUS_ORDER.forEach((status) => board.appendChild(createColumn(status)));
    body.appendChild(board);

    renderPersistentWork();

    const note = createElement(
      "p",
      "task-storage-note",
      "Личните бележки се пазят на това устройство; задачите на аватара и напомнянията се пазят в Firestore.",
    );
    body.appendChild(note);
  }

  function openJournal(event) {
    event?.preventDefault();
    event?.stopImmediatePropagation();
    if (!storageKey) return;
    drawer.hidden = false;
    backdrop.hidden = false;
    sidebar.classList.remove("mobile-visible");
    renderJournal();
    void refreshRemoteWork();
  }

  function openCurrentNext() {
    openJournal();
    const card = body.querySelector(`[data-task-id="${CURRENT_NEXT_TASK_ID}"]`);
    if (!card) return;
    card.classList.add("task-card-highlighted");
    if (typeof card.scrollIntoView === "function") {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function openTask() {
    openJournal();
    body.querySelector("#taskJournalInput")?.focus({ preventScroll: true });
  }

  function openReminder() {
    openJournal();
    body.querySelector('[data-reminder-form] input[name="title"]')?.focus({ preventScroll: true });
  }

  function addTask(form) {
    if (!storageKey) return;
    const input = form.elements.task;
    const taskTitle = input.value.trim();
    if (!taskTitle) {
      input.focus();
      return;
    }
    tasks.unshift({
      id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: taskTitle,
      detail: "Добавена от Дневника на задачите.",
      status: "now",
      priority: "Нова задача",
    });
    saveTasks();
    renderJournal();
  }

  async function refreshRemoteWork() {
    if (!storageKey) return;
    const revision = identityRevision;
    try {
      const reminderResponse = await fetch("/api/reminders", { cache: "no-store" });
      if (!reminderResponse.ok) throw new Error("Напомнянията временно не са достъпни.");
      const reminderData = await reminderResponse.json();
      if (revision !== identityRevision) return;
      reminders = Array.isArray(reminderData.items) ? reminderData.items : [];
      remoteError = "";
    } catch (error) {
      if (revision !== identityRevision) return;
      remoteError = error.message || "Устойчивите задачи не са достъпни.";
    }
    if (revision === identityRevision && !drawer.hidden && body.querySelector(".task-journal-summary")) renderJournal();
  }

  function renderPersistentWork() {
    const section = createElement("section", "task-persistent-work");
    if (remoteError) section.appendChild(createElement("p", "task-remote-error", remoteError));
    // The full AI runs and result evidence live in Projects, not a second
    // incomplete read-only board. Preserve the journal's real reminders and
    // local tasks; this is a navigation-only change.
    const label = "AI задачи и резултати в „Проекти“";
    const results = createElement("button", "task-reminder-delivered", globalThis.NovariumLocale?.text?.(label) ?? label);
    results.type = "button";
    results.addEventListener("click", () => {
      document.getElementById("closeDataDrawerBtn")?.click();
      drawer.hidden = true;
      backdrop.hidden = true;
      if (globalThis.NovariumV2?.openSheet) void globalThis.NovariumV2.openSheet("projects");
      else document.dispatchEvent(new CustomEvent("novarium:daily-plan"));
    });
    section.appendChild(results);
    section.appendChild(createElement("h3", "", "Устойчиви напомняния"));
    const form = createElement("form", "task-reminder-form");
    form.dataset.reminderForm = "";
    const reminderTitle = createElement("input");
    reminderTitle.name = "title";
    reminderTitle.type = "text";
    reminderTitle.maxLength = 240;
    reminderTitle.placeholder = "За какво да напомня?";
    reminderTitle.required = true;
    const dueAt = createElement("input");
    dueAt.name = "dueAt";
    dueAt.type = "datetime-local";
    dueAt.required = true;
    const submit = createElement("button", "", "Запази напомнянето");
    submit.type = "submit";
    form.append(reminderTitle, dueAt, submit);
    section.appendChild(form);

    const reminderList = createElement("div", "task-reminder-list");
    if (!reminders.length) {
      reminderList.appendChild(createElement("p", "task-empty", "Няма напомняния."));
    }
    for (const reminder of reminders) {
      const card = createElement("article", "task-persistent-card");
      const label = reminder.status === "delivered" ? "Доставено" : "Чака";
      card.append(
        createElement("strong", "", reminder.title),
        createElement(
          "p",
          "",
          `${label} · ${new Date(reminder.dueAt).toLocaleString()}`,
        ),
      );
      if (
        reminder.status === "scheduled" &&
        Date.parse(reminder.dueAt) <= Date.now()
      ) {
        const delivered = createElement("button", "task-reminder-delivered", "Отбележи като доставено");
        delivered.type = "button";
        delivered.dataset.reminderDelivered = reminder.id;
        card.appendChild(delivered);
      }
      reminderList.appendChild(card);
    }
    section.appendChild(reminderList);
    body.appendChild(section);
  }

  async function saveReminder(form) {
    if (!storageKey) return;
    const revision = identityRevision;
    const title = form.elements.title.value.trim();
    const date = new Date(form.elements.dueAt.value);
    if (!title || Number.isNaN(date.getTime())) return;
    const fingerprint = `${title}\0${date.toISOString()}`;
    if (fingerprint !== pendingReminderFingerprint) {
      pendingReminderFingerprint = fingerprint;
      pendingReminderKey = globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID()
        : `reminder-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      const response = await fetch("/api/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          dueAt: date.toISOString(),
          idempotencyKey: pendingReminderKey,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Напомнянето не беше записано.");
      if (revision !== identityRevision) return;
      pendingReminderFingerprint = "";
      pendingReminderKey = "";
      await refreshRemoteWork();
    } catch (error) {
      if (revision !== identityRevision) return;
      remoteError = error.message;
      if (!drawer.hidden && body.querySelector(".task-journal-summary")) renderJournal();
    }
  }

  async function markReminderDelivered(reminderId) {
    if (!storageKey) return;
    const revision = identityRevision;
    try {
      const response = await fetch(
        `/api/reminders/${encodeURIComponent(reminderId)}/delivered`,
        { method: "POST" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Напомнянето не беше отбелязано.");
      if (revision !== identityRevision) return;
      await refreshRemoteWork();
    } catch (error) {
      if (revision !== identityRevision) return;
      remoteError = error.message;
      if (!drawer.hidden && body.querySelector(".task-journal-summary")) renderJournal();
    }
  }

  body.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-task-add-form]");
    const reminderForm = event.target.closest("[data-reminder-form]");
    if (form) {
      event.preventDefault();
      addTask(form);
    } else if (reminderForm) {
      event.preventDefault();
      void saveReminder(reminderForm);
    }
  });

  body.addEventListener("click", (event) => {
    const deliveredButton = event.target.closest("[data-reminder-delivered]");
    if (deliveredButton) {
      void markReminderDelivered(deliveredButton.dataset.reminderDelivered);
      return;
    }
    const moveButton = event.target.closest("[data-task-move]");
    if (moveButton) {
      const task = tasks.find(
        (item) => item.id === moveButton.dataset.taskMove,
      );
      if (!task || !visibleTasks().includes(task)) return;
      task.status = nextStatus(task.status);
      task.priority = STATUS_META[task.status].label;
      saveTasks();
      renderJournal();
      return;
    }

    const removeButton = event.target.closest("[data-task-remove]");
    if (!removeButton) return;
    tasks = tasks.filter((item) => item.id !== removeButton.dataset.taskRemove);
    saveTasks();
    renderJournal();
  });

  button.addEventListener("click", openJournal, true);

  globalThis.SynchronTaskJournal = Object.freeze({
    open: openJournal,
    openTask,
    openReminder,
    openCurrentNext,
    setNextStep,
    statuses: STATUS_ORDER,
    setIdentity,
    get storageKey() { return storageKey; },
    roadmapVersion: ROADMAP_VERSION,
    currentNextTaskId: CURRENT_NEXT_TASK_ID,
  });
})();
