// "Моят ден" for the v2 shell: the day plan, tasks, reminders and routines in
// one sheet. Loaded only when the tab is first pressed. The counts come from
// the person's own lists (/api/todos, /api/reminders, /api/routines); every
// entry opens the module that already does the work.
import {
  createSheet,
  heading,
  note,
  sheetButton,
  sheetRow,
  show,
} from "./sheet.mjs";

let sheet = null;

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
  if (count === null) return "Не можах да прочета списъка";
  if (count === 0) return "Нищо за момента";
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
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

function build(context) {
  const dialog = createSheet("Моят ден");
  const go = (action) => () => {
    dialog.close();
    context.closeMobileMenu();
    action();
  };
  const plan = sheetButton(
    "Покажи деня ми",
    "fa-sun",
    go(() => context.dispatch("novarium:daily-plan")),
    { v2Day: "plan" },
  );
  plan.classList.add("v2-sheet-primary");
  const lists = document.createElement("div");
  lists.className = "v2-sheet-list";
  lists.dataset.v2DayLists = "";
  dialog.append(heading("Моят ден"), plan, lists);
  dialog.append(
    sheetButton(
      "Моята седмица",
      "fa-calendar-week",
      go(() => context.dispatch("novarium:weekly-plan")),
      {
        v2Day: "week",
      },
    ),
  );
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
      "Задачи",
      countText(counts?.todos ?? null, "отворена", "отворени"),
      "fa-list-check",
      go(() => context.dispatch("novarium:todos")),
      { v2Day: "todos" },
    ),
    sheetRow(
      "Напомняния",
      countText(counts?.reminders ?? null, "предстоящо", "предстоящи"),
      "fa-bell",
      go(() => document.getElementById("focusBtn")?.click()),
      { v2Day: "reminders" },
    ),
    sheetRow(
      "Рутини",
      countText(counts?.routines ?? null, "рутина", "рутини"),
      "fa-repeat",
      go(() => context.dispatch("novarium:routines")),
      { v2Day: "routines" },
    ),
  );
}

export function open(context) {
  if (!sheet) sheet = build(context);
  const lists = sheet.querySelector("[data-v2-day-lists]");
  lists.replaceChildren(note("Зареждам…"));
  show(sheet);
  return summary().then((counts) => {
    fill(sheet, context, counts);
    return sheet;
  });
}
