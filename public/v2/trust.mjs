// "Център за доверие" for the v2 shell: what the person has stored (GET
// /api/trust-center), where to take a copy, and the history of recent actions
// with the option to undo one (GET /api/undo, POST /api/undo/:id). Loaded
// only when it is first opened; on a computer it opens in the right work
// area, on a phone as a sheet (sheet.mjs). Text is set with textContent only.
//
// Undo is honest: the server marks the entry as undone and keeps its earlier
// state, it does not change stored data by itself (applied: false), and the
// screen says so. Nothing is undone before the person confirms it.
import { createSheet, heading, note, sheetButton, show } from "./sheet.mjs";

export const COUNT_LABELS = Object.freeze({
  memories: "Спомени в паметта",
  conversations: "Разговори",
  files: "Моите файлове",
  tasks: "Задачи",
});

const MISSING_LABELS = Object.freeze({
  memories: "паметта",
  conversations: "разговорите",
  files: "файловете",
  tasks: "задачите",
});

const ERRORS = Object.freeze({
  AUTH_REQUIRED: "Влез в профила си, за да видиш своите данни.",
  UNDO_NOT_FOUND: "Това действие вече го няма в историята.",
  UNDO_ALREADY_DONE: "Действието вече е отменено.",
  UNDO_FAILED: "Действието не може да се отмени.",
  NETWORK: "Няма връзка. Опитай отново след малко.",
  FAILED: "Не можах да заредя това сега. Опитай отново след малко.",
});

const ACTION_ID = /^[A-Za-z0-9_-]{1,100}$/u;

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function count(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

export function formatDate(value, locale = "bg-BG") {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

// The overview as plain rows, plus what could not be read and where the copy
// is. Only the account's own export path is accepted as a link.
export function describeOverview(body) {
  const counts = body?.counts || {};
  const rows = Object.keys(COUNT_LABELS).map((key) => ({
    key,
    label: COUNT_LABELS[key],
    value: count(counts[key]),
  }));
  const missing = (Array.isArray(body?.missing) ? body.missing : [])
    .filter((name) => Object.hasOwn(MISSING_LABELS, name))
    .map((name) => MISSING_LABELS[name]);
  const exportPath =
    body?.actions?.export === "/api/account/export"
      ? "/api/account/export"
      : null;
  return {
    rows,
    missing: missing.length
      ? `Не можах да прочета ${missing.join(", ")} този път; броят им може да е по-голям.`
      : "",
    exportPath,
    canDelete: body?.actions?.delete === "/api/account/delete",
    generatedAt: formatDate(body?.generatedAt),
  };
}

// One history entry as plain strings; entries without a safe id are dropped.
export function describeAction(action) {
  const id = typeof action?.id === "string" ? action.id : "";
  if (!ACTION_ID.test(id)) return null;
  return {
    id,
    label: text(action.label, 200) || text(action.actionType, 80) || "Действие",
    when: formatDate(action.createdAt),
    undone: Boolean(action.undoneAt),
  };
}

async function request(url, { fetchImpl, method = "GET", signal } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
  } catch {
    return { ok: false, error: ERRORS.NETWORK, body: null };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.ok) return { ok: true, error: null, body };
  const code = typeof body?.code === "string" ? body.code : "";
  return {
    ok: false,
    error:
      response.status === 401
        ? ERRORS.AUTH_REQUIRED
        : Object.hasOwn(ERRORS, code)
          ? ERRORS[code]
          : ERRORS.FAILED,
    body: null,
  };
}

export async function fetchOverview({ fetchImpl = globalThis.fetch } = {}) {
  const answer = await request("/api/trust-center", { fetchImpl });
  return answer.ok
    ? { ok: true, error: null, overview: describeOverview(answer.body) }
    : { ok: false, error: answer.error, overview: null };
}

export async function fetchActions({ fetchImpl = globalThis.fetch } = {}) {
  const answer = await request("/api/undo", { fetchImpl });
  if (!answer.ok) return { ok: false, error: answer.error, actions: [] };
  const actions = Array.isArray(answer.body?.actions)
    ? answer.body.actions
    : [];
  return {
    ok: true,
    error: null,
    actions: actions.map(describeAction).filter(Boolean),
  };
}

// Called only after the person confirmed. The id is checked again here.
export async function undoAction(id, { fetchImpl = globalThis.fetch } = {}) {
  if (typeof id !== "string" || !ACTION_ID.test(id)) {
    return { ok: false, error: ERRORS.UNDO_NOT_FOUND, applied: false };
  }
  const answer = await request(`/api/undo/${encodeURIComponent(id)}`, {
    fetchImpl,
    method: "POST",
  });
  if (!answer.ok) return { ok: false, error: answer.error, applied: false };
  return { ok: true, error: null, applied: answer.body?.applied === true };
}

function row(label, value, data = {}) {
  const line = document.createElement("p");
  line.className = "v2-sheet-note";
  Object.assign(line.dataset, data);
  const name = document.createElement("span");
  name.textContent = `${label}: `;
  const number = document.createElement("strong");
  number.textContent = String(value);
  line.append(name, number);
  return line;
}

function button(label, onClick, data = {}, primary = false) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "v2-sheet-item";
  Object.assign(item.dataset, data);
  item.textContent = label;
  if (primary) item.classList.add("v2-sheet-primary");
  Object.assign(item.style, {
    width: "auto",
    minHeight: "var(--v2-tap)",
    border: "1px solid var(--v2-border)",
  });
  item.addEventListener("click", onClick);
  return item;
}

function renderOverview(section, answer) {
  if (!answer.ok) {
    section.replaceChildren(note(answer.error, { v2TrustError: "overview" }));
    return;
  }
  const { overview } = answer;
  const parts = overview.rows.map((item) =>
    row(item.label, item.value, { v2TrustCount: item.key }),
  );
  if (overview.missing) parts.push(note(overview.missing));
  if (overview.generatedAt) {
    parts.push(note(`Проверено: ${overview.generatedAt}`));
  }
  if (overview.exportPath) {
    const link = document.createElement("a");
    link.className = "v2-sheet-item";
    link.href = overview.exportPath;
    link.setAttribute("download", "");
    link.dataset.v2TrustExport = "";
    link.textContent = "Изтегли копие на моите данни";
    parts.push(link);
  }
  parts.push(
    note(
      overview.canDelete
        ? "Изтриването на профила е в „Моите данни“ и пита отделно."
        : "Профилът на собственика не се копира и не се трие от сайта.",
    ),
  );
  section.replaceChildren(...parts);
}

// "Отмени" first asks; only "Да, отмени" sends the request.
function actionRow(action, reload) {
  const item = document.createElement("div");
  item.className = "v2-sheet-note";
  item.dataset.v2UndoAction = action.id;
  const title = document.createElement("strong");
  title.textContent = action.label;
  const when = document.createElement("small");
  when.className = "v2-sheet-detail";
  when.textContent = action.undone ? `${action.when} · отменено` : action.when;
  const controls = document.createElement("div");
  Object.assign(controls.style, {
    display: "flex",
    flexWrap: "wrap",
    gap: "var(--v2-space-2)",
    marginTop: "var(--v2-space-2)",
  });
  const ask = () => {
    const question = document.createElement("span");
    question.textContent = "Сигурен ли си, че искаш да отмениш това?";
    const yes = button(
      "Да, отмени",
      async () => {
        yes.disabled = true;
        no.disabled = true;
        const result = await undoAction(action.id);
        controls.replaceChildren(
          note(
            !result.ok
              ? result.error
              : result.applied
                ? "Отменено."
                : "Отбелязано като отменено. Предишното състояние е запазено; данните не са променени автоматично.",
            { v2UndoResult: result.ok ? "ok" : "error" },
          ),
        );
        if (result.ok) setTimeout(reload, 1500);
      },
      { v2UndoConfirm: "yes" },
      true,
    );
    const no = button("Не", () => idle(), { v2UndoConfirm: "no" });
    controls.replaceChildren(question, yes, no);
    no.focus({ preventScroll: true });
  };
  const idle = () => {
    controls.replaceChildren(
      ...(action.undone
        ? []
        : [button("Отмени", ask, { v2UndoAsk: action.id })]),
    );
  };
  idle();
  item.append(title, document.createElement("br"), when, controls);
  return item;
}

async function loadActions(section) {
  section.replaceChildren(note("Зареждам…"));
  const answer = await fetchActions();
  if (!answer.ok) {
    section.replaceChildren(note(answer.error, { v2TrustError: "undo" }));
    return;
  }
  const reload = () => void loadActions(section);
  section.replaceChildren(
    ...(answer.actions.length
      ? answer.actions.map((action) => actionRow(action, reload))
      : [note("Още няма записани действия.")]),
    note("Историята пази последните действия до рестарт на сървъра."),
  );
}

let sheet = null;

function build() {
  const dialog = createSheet("Център за доверие");
  const overview = document.createElement("div");
  overview.className = "v2-sheet-list";
  overview.dataset.v2TrustOverview = "";
  const actions = document.createElement("div");
  actions.className = "v2-sheet-list";
  actions.dataset.v2TrustActions = "";
  dialog.append(
    heading("Център за доверие"),
    note("Какво пази NovariumAI за теб. Видимо само за теб."),
    overview,
    sheetButton("Моите данни и управление на профила", "fa-shield-halved", () => {
      dialog.close();
      document.getElementById("myDataBtn")?.click();
    }),
    heading("Последни действия"),
    actions,
    sheetButton("Обнови", "fa-rotate", () => void refresh(dialog), {
      v2TrustRefresh: "",
    }),
  );
  return dialog;
}

async function refresh(dialog) {
  const overview = dialog.querySelector("[data-v2-trust-overview]");
  overview.replaceChildren(note("Зареждам…"));
  await Promise.all([
    fetchOverview().then((answer) => renderOverview(overview, answer)),
    loadActions(dialog.querySelector("[data-v2-trust-actions]")),
  ]);
  return dialog;
}

export function open() {
  if (!sheet) sheet = build();
  show(sheet);
  return refresh(sheet);
}
