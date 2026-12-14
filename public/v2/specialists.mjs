// "Специалисти (30) + Скилове" for the v2 shell: lazy-loaded sheet showing
// the 8 core specialists first plus live search across all 30 presets and
// their real tools from GET /chat/assistants. Text is always set via
// textContent (never as HTML).
import {
  createSheet,
  heading,
  note,
  sheetButton,
  sheetRow,
  show,
} from "./sheet.mjs";

export const TOP_SPECIALIST_IDS = Object.freeze([
  "lawyer",
  "accountant",
  "business",
  "programmer",
  "marketing",
  "teacher",
  "translator",
  "doctor",
]);

export const MARKETPLACE_CTA = "Свържи ме с истински специалист от Пазара";

const DISCLAIMERS = Object.freeze({
  lawyer:
    "Този AI отговор е обща правна информация. За съвет по вашия случай се обърнете към адвокат.",
  doctor:
    "Този AI отговор е обща здравна информация. За диагноза или лечение се обърнете към лекар. При спешност се обадете на 112.",
});

let sheet = null;
let cachedItems = null;

export function specialistDisclaimer(id) {
  const key = typeof id === "string" ? id.trim() : "";
  if (!Object.hasOwn(DISCLAIMERS, key)) return null;
  return {
    text: DISCLAIMERS[key],
    marketplaceCta: MARKETPLACE_CTA,
    emergencyNumber: key === "doctor" ? "112" : null,
  };
}

export function formatToolsDetail(item) {
  const hint = typeof item?.hint === "string" ? item.hint.trim() : "";
  const tools = Array.isArray(item?.tools)
    ? item.tools
        .map((t) => (typeof t?.label === "string" ? t.label.trim() : ""))
        .filter(Boolean)
        .slice(0, 4)
    : [];
  if (hint && tools.length) return `${hint} · ${tools.join(", ")}`;
  return hint || tools.join(", ");
}

export function filterSpecialists(items, query = "") {
  const list = Array.isArray(items) ? items : [];
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!q) return list;
  return list.filter((item) => {
    const label = String(item?.label || "").toLowerCase();
    const hint = String(item?.hint || "").toLowerCase();
    const id = String(item?.id || "").toLowerCase();
    const tools = Array.isArray(item?.tools)
      ? item.tools.map((t) => String(t?.label || "").toLowerCase()).join(" ")
      : "";
    return (
      label.includes(q) ||
      hint.includes(q) ||
      id.includes(q) ||
      tools.includes(q)
    );
  });
}

export function partitionSpecialists(items) {
  const list = Array.isArray(items) ? items : [];
  const byId = new Map(list.map((item) => [item?.id, item]));
  const top = TOP_SPECIALIST_IDS.map((id) => byId.get(id)).filter(Boolean);
  const topSet = new Set(TOP_SPECIALIST_IDS);
  const rest = list.filter((item) => item && !topSet.has(item.id));
  return { top, rest };
}

export async function fetchSpecialists(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== "function") return null;
  try {
    const response = await fetchImpl("/chat/assistants", {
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

function selectSpecialist(item, dialog, context) {
  const id = String(item?.id || "");
  document.dispatchEvent(
    new CustomEvent("novarium:select-assistant", {
      detail: {
        id,
        label: String(item?.label || ""),
        icon: typeof item?.icon === "string" ? item.icon : "fa-user-tie",
        tools: Array.isArray(item?.tools) ? item.tools : [],
        item: item && typeof item === "object" ? item : null,
      },
    }),
  );
  dialog.close();
  context?.closeMobileMenu?.();
}

function renderList(container, items, query, dialog, context) {
  const filtered = filterSpecialists(items, query);
  if (!filtered.length) {
    container.replaceChildren(note("Няма намерен специалист за това търсене."));
    return;
  }

  const nodes = [];
  // One „Свържи ме с истински специалист“ button for the whole list, after the
  // first specialist that needs it (Юрист and Лекар used to show it twice).
  let marketButtonShown = false;
  const appendCard = (item) => {
    const icon =
      typeof item?.icon === "string" && item.icon.startsWith("fa-")
        ? item.icon
        : "fa-user-tie";
    nodes.push(
      sheetRow(
        String(item?.label || item?.id || "Специалист"),
        formatToolsDetail(item),
        icon,
        () => selectSpecialist(item, dialog, context),
        { v2Specialist: String(item?.id || "") },
      ),
    );
    const notice = specialistDisclaimer(item?.id);
    if (notice) {
      nodes.push(note(notice.text, { v2SpecialistNotice: item.id }));
      if (marketButtonShown) return;
      marketButtonShown = true;
      nodes.push(
        sheetButton(
          notice.marketplaceCta,
          "fa-store",
          () => {
            dialog.close();
            context?.closeMobileMenu?.();
            context?.dispatch?.("novarium:marketplace");
          },
          { v2SpecialistMarket: item.id },
        ),
      );
    }
  };

  if (query.trim()) {
    filtered.forEach(appendCard);
  } else {
    const { top, rest } = partitionSpecialists(filtered);
    if (top.length) {
      nodes.push(heading("Топ 8 плъгина"));
      top.forEach(appendCard);
    }
    if (rest.length) {
      nodes.push(heading(`Всички останали (${rest.length})`));
      rest.forEach(appendCard);
    }
  }

  container.replaceChildren(...nodes);
}

function build(context) {
  const dialog = createSheet("Плъгини и умения");
  const search = document.createElement("input");
  search.type = "search";
  search.className = "v2-sheet-search";
  search.placeholder = "Търси плъгин или умение…";
  search.setAttribute("aria-label", "Търси плъгин или умение");

  const list = document.createElement("div");
  list.className = "v2-sheet-list";
  list.dataset.v2SpecialistsList = "";

  search.addEventListener("input", () => {
    if (cachedItems) renderList(list, cachedItems, search.value, dialog, context);
  });

  dialog.append(heading("Плъгини (33) · Скилове"), search, list);
  return dialog;
}

export function open(context, { fetchImpl } = {}) {
  if (!sheet) sheet = build(context);
  const list = sheet.querySelector("[data-v2-specialists-list]");
  const search = sheet.querySelector('input[type="search"]');
  list.replaceChildren(note("Зареждам плъгините…"));
  show(sheet);
  return fetchSpecialists(fetchImpl).then((items) => {
    if (!items) {
      list.replaceChildren(note("Не можах да заредя списъка с плъгини."));
      return sheet;
    }
    cachedItems = items;
    renderList(list, items, search?.value || "", sheet, context);
    return sheet;
  });
}
