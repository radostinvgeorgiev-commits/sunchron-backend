// "Моят ден" for the v2 shell. Loaded only when the tab is first pressed.
// Combines tasks, reminders, routines and daily plan into one screen.

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&")
    .replace(/</g, "<")
    .replace(/>/g, ">")
    .replace(/"/g, """);
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) return { items: [] };
  return res.json().catch(() => ({ items: [] }));
}

function section(title, items, emptyText) {
  const wrap = document.createElement("section");
  wrap.className = "v2-day-section";
  const h = document.createElement("h3");
  h.textContent = title;
  wrap.append(h);
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "v2-day-empty";
    p.textContent = emptyText;
    wrap.append(p);
    return wrap;
  }
  const ul = document.createElement("ul");
  for (const item of items.slice(0, 8)) {
    const li = document.createElement("li");
    li.textContent = String(item.title || item.name || item.body || "—").slice(0, 120);
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

let panel = null;

export async function open() {
  if (panel) {
    panel.hidden = false;
    return panel;
  }
  panel = document.createElement("dialog");
  panel.className = "v2-day-panel";
  panel.setAttribute("aria-label", "Моят ден");

  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "✕";
  close.setAttribute("aria-label", "Затвори");
  close.addEventListener("click", () => panel.close());

  const title = document.createElement("h2");
  title.textContent = "Моят ден";

  const body = document.createElement("div");
  body.className = "v2-day-body";
  body.textContent = "Зареждане…";

  panel.append(close, title, body);
  document.body.append(panel);
  panel.showModal();

  const [tasks, reminders, routines, plan] = await Promise.all([
    fetchJson("/api/tasks?unfinished=true&limit=12"),
    fetchJson("/api/reminders"),
    fetchJson("/api/routines"),
    fetchJson("/api/daily-plan"),
  ]);

  body.replaceChildren(
    section("Задачи", tasks.items || [], "Няма активни задачи."),
    section("Напомняния", reminders.items || [], "Няма напомняния."),
    section("Рутини", routines.items || [], "Няма рутини."),
    section("Дневен план", plan.items || plan.steps || [], "Няма план за днес."),
  );
  return panel;
}
