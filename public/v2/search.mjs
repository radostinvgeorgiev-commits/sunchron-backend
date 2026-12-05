// "Търсене" for the v2 shell: one search over the person's own memories,
// conversations, files and tasks (GET /api/search). Loaded only when it is
// first opened; on a computer it opens in the right work area, on a phone as
// a sheet (sheet.mjs). Every text is set with textContent, never as HTML.
import { createSheet, heading, note, sheetRow, show } from "./sheet.mjs";

export const MAX_QUERY_LENGTH = 200;
const MAX_TITLE = 120;
const MAX_SNIPPET = 200;
const DEBOUNCE_MS = 300;

export const SOURCE_LABELS = Object.freeze({
  memory: "Памет",
  conversation: "Разговор",
  file: "Файл",
  task: "Задача",
});

const SOURCE_ICONS = Object.freeze({
  memory: "fa-brain",
  conversation: "fa-comments",
  file: "fa-file-lines",
  task: "fa-list-check",
});

const MISSING_LABELS = Object.freeze({
  memories: "паметта",
  conversations: "разговорите",
  files: "файловете",
  tasks: "задачите",
});

const ERRORS = Object.freeze({
  AUTH_REQUIRED: "Влез в профила си, за да търсиш.",
  SEARCH_QUERY_REQUIRED: "Напиши какво търсиш.",
  SEARCH_QUERY_TOO_LONG: "Търсенето е твърде дълго.",
  NETWORK: "Няма връзка. Опитай отново след малко.",
  FAILED: "Търсенето не успя. Опитай отново след малко.",
});

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// The query as it will be sent, or the reason it will not be.
export function normalizeQuery(raw) {
  const query = typeof raw === "string" ? raw.trim() : "";
  if (!query) return { query: "", error: ERRORS.SEARCH_QUERY_REQUIRED };
  if (query.length > MAX_QUERY_LENGTH) {
    return { query: "", error: ERRORS.SEARCH_QUERY_TOO_LONG };
  }
  return { query, error: null };
}

// One result as plain strings; unknown kinds and odd values are dropped.
export function describeResult(result) {
  if (!result || !Object.hasOwn(SOURCE_LABELS, result.sourceType)) return null;
  const label = SOURCE_LABELS[result.sourceType];
  const snippet = text(result.snippet, MAX_SNIPPET);
  return {
    sourceType: result.sourceType,
    id: typeof result.id === "string" ? result.id : "",
    title: text(result.title, MAX_TITLE) || "(без заглавие)",
    detail: snippet ? `${label} · ${snippet}` : label,
    icon: SOURCE_ICONS[result.sourceType],
  };
}

// Which parts could not be read this time, named in a sentence.
export function missingNote(missing) {
  const parts = (Array.isArray(missing) ? missing : [])
    .filter((name) => Object.hasOwn(MISSING_LABELS, name))
    .map((name) => MISSING_LABELS[name]);
  if (!parts.length) return "";
  return `Не можах да прегледам ${parts.join(", ")} този път.`;
}

export async function fetchSearch(
  raw,
  { fetchImpl = globalThis.fetch, signal } = {},
) {
  const { query, error } = normalizeQuery(raw);
  if (error) return { ok: false, error, results: [], missing: [] };
  let response;
  try {
    response = await fetchImpl(
      `/api/search?${new URLSearchParams({ q: query })}`,
      { cache: "no-store", credentials: "same-origin", signal },
    );
  } catch (cause) {
    if (cause?.name === "AbortError") throw cause;
    return { ok: false, error: ERRORS.NETWORK, results: [], missing: [] };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const code = typeof body?.code === "string" ? body.code : "";
    const known = Object.hasOwn(ERRORS, code) ? ERRORS[code] : ERRORS.FAILED;
    return {
      ok: false,
      error: response.status === 401 ? ERRORS.AUTH_REQUIRED : known,
      results: [],
      missing: [],
    };
  }
  return {
    ok: true,
    error: null,
    results: (Array.isArray(body?.results) ? body.results : [])
      .map(describeResult)
      .filter(Boolean),
    missing: Array.isArray(body?.missing) ? body.missing : [],
  };
}

// A result opens the place that already shows it.
function openResult(result, context, close) {
  if (result.sourceType === "conversation") {
    const button = [
      ...document.querySelectorAll("#conversationList button[data-session-id]"),
    ].find((item) => item.dataset.sessionId === result.id);
    if (!button) return false;
    close();
    button.click();
    return true;
  }
  const event = {
    memory: "novarium:avatar-profile",
    file: "novarium:knowledge-files",
    task: "novarium:todos",
  }[result.sourceType];
  close();
  context.dispatch(event);
  return true;
}

let sheet = null;
let pending = null;
let timer = null;

function render(dialog, context, answer) {
  const list = dialog.querySelector("[data-v2-search-results]");
  if (!answer.ok) {
    list.replaceChildren(note(answer.error, { v2SearchError: "" }));
    return;
  }
  const close = () => {
    dialog.close();
    context.closeMobileMenu?.();
  };
  const rows = answer.results.map((result) =>
    sheetRow(
      result.title,
      result.detail,
      result.icon,
      (event) => {
        if (!openResult(result, context, close)) {
          event.currentTarget.append(
            note("Отвори разговора от „История“ в лявата лента."),
          );
        }
      },
      { v2SearchResult: result.sourceType },
    ),
  );
  const missing = missingNote(answer.missing);
  list.replaceChildren(
    ...(rows.length ? rows : [note("Нищо не намерих.")]),
    ...(missing ? [note(missing, { v2SearchMissing: "" })] : []),
  );
}

async function run(dialog, context, raw) {
  const list = dialog.querySelector("[data-v2-search-results]");
  pending?.abort();
  const { error } = normalizeQuery(raw);
  if (error) {
    pending = null;
    list.replaceChildren(note(error));
    return;
  }
  const controller = new AbortController();
  pending = controller;
  list.replaceChildren(note("Търся…"));
  try {
    const answer = await fetchSearch(raw, { signal: controller.signal });
    if (pending === controller) render(dialog, context, answer);
  } catch {
    // An older search was replaced by a newer one.
  }
}

// app-v2.css has no rules for the search box yet, so it is styled here with
// the shared v2 tokens only (no fixed colours).
const FIELD_STYLE = Object.freeze({
  minHeight: "var(--v2-tap)",
  padding: "0 var(--v2-space-3)",
  border: "1px solid var(--v2-border)",
  borderRadius: "var(--v2-radius-md)",
  background: "var(--v2-surface-2)",
  color: "var(--v2-text)",
  font: "500 var(--v2-text-md) / 1.2 var(--v2-font)",
});

function build(context) {
  const dialog = createSheet("Търсене");
  const form = document.createElement("form");
  form.className = "v2-search-form";
  form.setAttribute("role", "search");
  const input = document.createElement("input");
  input.type = "search";
  input.name = "q";
  input.className = "v2-search-input";
  input.maxLength = MAX_QUERY_LENGTH;
  input.placeholder = "Памет, разговори, файлове, задачи…";
  input.setAttribute("aria-label", "Търси в моите неща");
  input.dataset.v2SearchInput = "";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "v2-search-submit";
  submit.textContent = "Търси";
  Object.assign(form.style, {
    display: "flex",
    gap: "var(--v2-space-2)",
    margin: "0 0 var(--v2-space-3)",
  });
  Object.assign(input.style, FIELD_STYLE, { flex: "1 1 auto", minWidth: "0" });
  Object.assign(submit.style, FIELD_STYLE, {
    borderColor: "var(--v2-accent)",
    background: "var(--v2-accent)",
    color: "var(--v2-on-accent)",
    fontWeight: "700",
    cursor: "pointer",
  });
  form.append(input, submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    clearTimeout(timer);
    void run(dialog, context, input.value);
  });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => void run(dialog, context, input.value),
      DEBOUNCE_MS,
    );
  });
  const results = document.createElement("div");
  results.className = "v2-sheet-list";
  results.dataset.v2SearchResults = "";
  results.setAttribute("aria-live", "polite");
  results.append(
    note("Търси само в твоите неща: памет, разговори, файлове и задачи."),
  );
  dialog.append(heading("Търсене"), form, results);
  return dialog;
}

export function open(context, query = "") {
  if (!sheet) sheet = build(context);
  show(sheet);
  const input = sheet.querySelector("[data-v2-search-input]");
  if (query) {
    input.value = String(query).slice(0, MAX_QUERY_LENGTH);
    void run(sheet, context, input.value);
  }
  input.focus({ preventScroll: true });
  return sheet;
}
