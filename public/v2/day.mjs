// Personal day and project views. The single project list is loaded on demand.
// The counts come from
// the person's own lists (/api/todos, /api/reminders, /api/routines); every
// entry opens the module that already does the work.
import {
  createNavigationSheet,
  navigationText,
  heading,
  note,
  sheetButton,
  sheetRow,
  show,
} from "./sheet.mjs";

import {
  artifactLink,
  el,
  personalRequest,
  personalDelete,
  readPersonalSkills,
  validEvidence,
  validPersonalResult,
} from "./personal-skills.mjs";

import { ownerAllowed } from "./owner-access.mjs";

let sheet = null;
let daySheet = null;
let revision = 0;
const LABELS = Object.freeze({
  queued: "Чака",
  retry_wait: "Чака повторен опит",
  waiting_permission: "Чака връзка или разрешение",
  planning: "Планиране",
  running: "Работи",
  paused: "Пауза",
  waiting_input: "Липсва информация",
  waiting_confirmation: "Чака потвърждение",
  partial: "Частично изпълнена",
  completed: "Завършена",
  failed: "Неуспешна",
  cancelled: "Спряна",
  scheduled: "Насрочена",
  ready: "Готова за ръчно стартиране",
  active: "Активна",
});

export function taskStatus(run, personal = false) {
  const evidence = personal ? run?.result?.evidence : run?.verificationEvidence;
  const proven = personal
    ? validPersonalResult(run)
    : Array.isArray(evidence) &&
      evidence.some(
        (item) => item?.verified === true && item.source && item.facts?.length,
      );
  if (
    personal &&
    run?.status === "queued" &&
    run.schedule !== "manual" &&
    dateLabel(run.nextRunAt)
  )
    return "Насрочена";
  return run?.status === "completed" && !proven
    ? "Отчетена като завършена, без проверено доказателство"
    : LABELS[run?.status] || "Неизвестен статус";
}

function dateLabel(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function evidenceNodes(evidence, personal, result) {
  return (Array.isArray(evidence) ? evidence : []).slice(0, 10).map((item) => {
    const source = personal ? item?.tool : item?.source;
    const at = personal ? dateLabel(item?.timestamp) : "";
    const facts = Array.isArray(item?.facts) ? item.facts.join(" · ") : "";
    return el(
      "p",
      `${personal ? (validEvidence(item, result) ? "Отчетен инструмент" : "Непотвърден инструмент") : item?.verified === true ? "Проверен източник" : "Непотвърден източник"}: ${source || "Няма"}${at ? ` · ${at}` : ""}${facts ? ` · ${facts}` : ""}`,
    );
  });
}

function taskActions(run, personal) {
  if (!run?.id) return [];
  if (personal) {
    if (!/^[a-f0-9]{64}$/u.test(run.id)) return [];
    if (["cancelled", "completed"].includes(run.status))
      return [["delete", "Изтрий"]];
    return [
      ...(["ready", "queued", "retry_wait"].includes(run.status) &&
      run.schedule === "manual"
        ? [["run", "Изпълни"]]
        : []),
      ...(["ready", "queued", "retry_wait", "running"].includes(run.status)
        ? [["pause", "Пауза"]]
        : []),
      ...(["paused", "failed", "waiting_permission"].includes(run.status)
        ? [["resume", "Възстанови"]]
        : []),
      ["cancel", "Спри"],
      ...(run.status === "failed" ? [["delete", "Изтрий"]] : []),
    ];
  }
  return [
    ...(["planning", "running", "partial"].includes(run.status)
      ? [["pause", "Пауза"]]
      : []),
    ...(["paused", "partial", "failed"].includes(run.status)
      ? [["resume", "Възстанови"]]
      : []),
    ...(!["completed", "cancelled"].includes(run.status)
      ? [["cancel", "Спри"]]
      : []),
  ];
}

export function taskCard(run, personal, refresh) {
  const card = el("article", "", "v2-skill-card");
  card.dataset.v2DayRun = run.id || "";
  card.append(
    el("h4", String(run.title || "AI задача")),
    el("p", taskStatus(run, personal), "v2-skill-status"),
  );
  const when = dateLabel(run.nextAttemptAt || run.nextRunAt || run.dueAt);
  if (when)
    card.append(
      el(
        "p",
        `${personal ? (run.nextAttemptAt ? "Следващ повторен опит" : "Следващо изпълнение") : "Срок"}: ${when}`,
      ),
    );
  if (personal) {
    card.append(
      el(
        "p",
        `Резултат: ${validPersonalResult(run) ? "последно записано изпълнение с доказателства" : run.result ? "непотвърдено изпълнение" : "няма записан артефакт"}`,
      ),
    );
    const completed = dateLabel(run.result?.completedAt);
    if (completed)
      card.append(el("p", `Последен отчетен резултат: ${completed}`));
    if (validPersonalResult(run)) {
      const path = run.result.executionPath;
      card.append(
        el(
          "p",
          path === "due_worker"
            ? "Последно успешно изпълнение: фонов работник (не доказва автоматичен график)."
            : path === "interactive"
              ? "Последно успешно изпълнение: ръчно стартиране."
              : "Начинът на стартиране на стария резултат не е записан.",
        ),
      );
    }
    if (run.lastError)
      card.append(
        el(
          "p",
          `Последна грешка: ${typeof run.lastError === "string" ? run.lastError : String(run.lastError.message || "Изпълнението не е потвърдено")}`,
        ),
      );
    const cost = Number.isFinite(run.result?.costUnits)
      ? `${run.result.costUnits} единици`
      : "Не е отчетена";
    const budget = Number.isFinite(run.budgetUnits)
      ? `${run.budgetUnits} единици`
      : "Не е указан";
    card.append(el("p", `Цена: ${cost} · Лимит: ${budget}`));
    for (const artifact of Array.isArray(run.result?.artifacts)
      ? run.result.artifacts
      : []) {
      const link = artifactLink(run, artifact);
      if (link) card.append(link, el("p", `SHA-256: ${artifact.sha256}`));
    }
  } else {
    card.append(el("p", "Цена или лимит: не са върнати от услугата"));
    if (run.nextAction)
      card.append(el("p", `Следваща стъпка: ${run.nextAction}`));
  }
  const nodes = evidenceNodes(
    personal ? run.result?.evidence : run.verificationEvidence,
    personal,
    run.result,
  );
  card.append(
    ...(nodes.length
      ? nodes
      : [el("p", "Няма записано доказателство за резултат.")]),
  );
  const actions = el("div", "", "v2-skill-actions");
  const message = el("p", "", "v2-skill-status");
  message.setAttribute("role", "status");
  for (const [action, label] of taskActions(run, personal)) {
    const button = sheetButton(
      label,
      action === "pause"
        ? "fa-pause"
        : action === "cancel"
          ? "fa-stop"
          : action === "delete"
            ? "fa-trash"
            : "fa-play",
      async () => {
        if (button.disabled) return;
        if (
          action === "cancel" &&
          !globalThis.confirm("Да спра ли тази задача?")
        )
          return;
        if (
          action === "delete" &&
          !globalThis.confirm(
            "Да изтрия ли необратимо тази задача и всичките ѝ записани артефакти?",
          )
        )
          return;
        const buttons = [...actions.querySelectorAll("button")];
        buttons.forEach((b) => (b.disabled = true));
        message.textContent = "Изпращам заявката…";
        try {
          if (personal && action === "delete") await personalDelete(run.id);
          else if (personal)
            await personalRequest(`/${encodeURIComponent(run.id)}/${action}`);
          else {
            const response = await fetch(
              `/api/task-runs/${encodeURIComponent(run.id)}/${action}`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                  action === "pause"
                    ? {
                        reason:
                          "Потребителят постави задачата на пауза от Проекти.",
                      }
                    : {},
                ),
              },
            );
            if (!response.ok) throw new Error("Услугата отказа промяната.");
          }
          await refresh();
        } catch (error) {
          message.textContent = `${error?.message || "Заявката не е потвърдена."} Обнови списъка преди повторение.`;
          buttons.forEach((b) => (b.disabled = false));
        }
      },
    );
    actions.append(button);
  }
  if (personal && run.status === "waiting_permission")
    actions.append(
      sheetButton(navigationText("Провери връзките"), "fa-plug", () => {
        card.closest("dialog, .v2-panel")?.close?.();
        globalThis.NovariumV2?.openSheet("connections");
      }),
    );
  card.append(actions, message);
  return card;
}

function renderRuns(target, runs, personal, refresh) {
  if (runs === null) {
    target.append(
      note(navigationText("Списъкът не можа да се зареди. Обнови или опитай отново.")),
    );
    return;
  }
  if (!runs.length) {
    target.append(note(navigationText("Няма задачи в този списък.")));
    return;
  }
  const scheduled = (run) =>
    run.status === "scheduled" ||
    (personal &&
      run.status === "queued" &&
      run.schedule !== "manual" &&
      Boolean(dateLabel(run.nextRunAt)));
  const groups = [
    [
      "Текущи и чакащи",
      (run) =>
        !["completed", "cancelled"].includes(run.status) && !scheduled(run),
    ],
    ["Насрочени", scheduled],
    [
      "Завършени и спрени",
      (run) => ["completed", "cancelled"].includes(run.status),
    ],
  ];
  for (const [label, matches] of groups) {
    const items = runs.filter(matches);
    if (items.length)
      target.append(
        heading(navigationText(label)),
        ...items.map((run) => taskCard(run, personal, refresh)),
      );
  }
}

async function readItems(url) {
  try {
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    const data = await response.json();
    return Array.isArray(data?.items) ? data.items : null;
  } catch {
    return null;
  }
}

function countText(count, one, many) {
  if (count === null) return navigationText("Не можах да прочета списъка");
  if (count === 0) return navigationText("Нищо за момента");
  return `${count} ${navigationText(count === 1 ? one : many)}`;
}

export async function summary() {
  const [todos, reminders, routines] = await Promise.all([
    readItems("/api/todos"),
    readItems("/api/reminders"),
    readItems("/api/routines"),
  ]);
  return {
    todos: todos && todos.filter((item) => !item?.done).length,
    reminders:
      reminders &&
      reminders.filter((item) => item?.status === "scheduled").length,
    routines: routines && routines.length,
  };
}

// Calendar/day stays lightweight; the complete task dashboard lives only in
// Projects. Both use the same existing event handlers and no new data path.
export function open(context) {
  if (!daySheet) {
    daySheet = createNavigationSheet("Моят ден");
    const go = (action) => () => {
      daySheet.close();
      context.closeMobileMenu();
      action();
    };
    const plan = sheetButton(navigationText("Покажи деня ми"), "fa-sun",
      go(() => context.dispatch("novarium:daily-plan")), { v2Day: "plan" });
    plan.classList.add("v2-sheet-primary");
    daySheet.append(
      heading(navigationText("Моят ден")), plan,
      sheetButton(navigationText("Моята седмица"), "fa-calendar-week",
        go(() => context.dispatch("novarium:weekly-plan")), { v2Day: "week" }),
      sheetButton(navigationText("Календар"), "fa-calendar-days",
        go(() => document.getElementById("googleCalendarBtn")?.click())),
    );
    const shell = document.getElementById("appShell");
    if (shell) new MutationObserver(() => { if (shell.hidden) daySheet.close(); }).observe(shell, {
      attributes: true, attributeFilter: ["hidden"],
    });
  }
  return show(daySheet);
}

function build(context) {
  const dialog = createNavigationSheet("Проекти");
  const ownerGroup = document.createElement("div");
  ownerGroup.className = "v2-sheet-list";
  ownerGroup.dataset.v2ProjectOwner = "";
  const ownerGo = (action) => () => {
    if (!ownerAllowed()) return;
    dialog.close();
    context.closeMobileMenu();
    action();
  };
  ownerGroup.append(
    heading(navigationText("Работно пространство на собственика")),
    sheetButton(navigationText("Управлявай проектите"), "fa-folder-tree",
      ownerGo(() => document.getElementById("projectsMenuBtn")?.click())),
    sheetButton(navigationText("Работа и контролен център"), "fa-sliders",
      ownerGo(() => context.openSheet("ownerTools"))),
  );
  const refreshOwner = () => { ownerGroup.hidden = !ownerAllowed(); };
  new MutationObserver(refreshOwner).observe(document.body, { attributes: true, attributeFilter: ["data-user-role"] });
  const shell = document.getElementById("appShell");
  const projects = document.getElementById("projectsMenuBtn");
  if (shell) new MutationObserver(refreshOwner).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  if (projects) new MutationObserver(refreshOwner).observe(projects, { attributes: true, attributeFilter: ["hidden"] });
  refreshOwner();
  const lists = document.createElement("div");
  lists.className = "v2-sheet-list";
  lists.dataset.v2DayLists = "";
  const runs = el("div", "", "v2-sheet-list");
  runs.dataset.v2DayRuns = "";
  runs.setAttribute("aria-live", "polite");
  if (shell)
    new MutationObserver(() => {
      if (!shell.hidden) return;
      revision++;
      runs.replaceChildren();
      lists.replaceChildren();
      dialog.close();
    }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  const refresh = sheetButton(navigationText("Обнови задачите"), "fa-rotate", () => openProjects(context));
  dialog.append(heading(navigationText("Проекти и задачи")), ownerGroup, lists, refresh, runs);
  return dialog;
}

function fill(dialog, context, counts) {
  const lists = dialog.querySelector("[data-v2-day-lists]");
  const go = (action) => () => {
    dialog.close();
    context.closeMobileMenu();
    action();
  };
  lists.replaceChildren(
    sheetRow(
      navigationText("Лични отметки"),
      countText(counts?.todos ?? null, "отворена", "отворени"),
      "fa-list-check",
      go(() => context.dispatch("novarium:todos")),
      { v2Day: "todos" },
    ),
    sheetRow(
      navigationText("Работни задачи и напомняния"),
      countText(counts?.reminders ?? null, "предстоящо", "предстоящи"),
      "fa-bell",
      go(() => document.getElementById("focusBtn")?.click()),
      { v2Day: "reminders" },
    ),
    sheetRow(
      navigationText("Рутини"),
      countText(counts?.routines ?? null, "рутина", "рутини"),
      "fa-repeat",
      go(() => context.dispatch("novarium:routines")),
      { v2Day: "routines" },
    ),
  );
}

export function openProjects(context) {
  if (!sheet) sheet = build(context);
  sheet.querySelector("[data-v2-project-owner]").hidden = !ownerAllowed();
  const lists = sheet.querySelector("[data-v2-day-lists]");
  const target = sheet.querySelector("[data-v2-day-runs]");
  lists.replaceChildren(note(navigationText("Зареждам…")));
  target.replaceChildren(note(navigationText("Зареждам задачите…")));
  const request = ++revision;
  show(sheet);
  return Promise.all([
    summary(),
    readItems("/api/task-runs"),
    readPersonalSkills(),
  ]).then(([counts, runs, personal]) => {
    if (request !== revision) return sheet;
    fill(sheet, context, counts);
    target.replaceChildren(heading(navigationText("AI задачи на аватара")));
    renderRuns(target, runs, false, () => openProjects(context));
    target.append(heading(navigationText("Лични умения и резултати")));
    if (personal) {
      // A configured worker is not proof of actual scheduled execution.
      target.append(
        note(
          navigationText(personal.workerConfigured
            ? "Фоновият работник е конфигуриран; изпълнението се доказва от резултатите."
            : "Фоновото изпълнение още не е конфигурирано."),
        ),
      );
      renderRuns(target, personal.jobs, true, () => openProjects(context));
    } else
      target.append(
        note(navigationText("Личните изпълними умения не са достъпни или още не са свързани.")),
      );
    return sheet;
  });
}
