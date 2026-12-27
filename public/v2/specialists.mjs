// Асистенти: search or category first; advice presets and actual executable
// skills are shown separately. No inferred readiness from role labels.
import {
  createSheet,
  heading,
  note,
  sheetButton,
  sheetRow,
  show,
} from "./sheet.mjs";

import {
  el,
  readPersonalSkills,
  renderSkillForm,
  skillExecutable,
  skillReadiness,
} from "./personal-skills.mjs";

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
let personal = null;
let custom = null;
let generation = 0;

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
  document.getElementById("chatInput")?.focus({ preventScroll: true });
}

const CATEGORIES = Object.freeze({
  popular: "Основни",
  personal: "Изпълними умения",
  all: "Всички консултанти",
  custom: "Мои асистенти",
});

function renderList(container, items, query, category, dialog, context) {
  const filtered = filterSpecialists(items, query);
  const skills = personal?.skills || [];
  const nodes =
    dialog.dataset.avatarTaskMode === "true" || dialog.dataset.skillsOnly === "true"
      ? []
      : [
          sheetButton(
            "Моят аватар (без специалист)",
            "fa-robot",
            () => selectSpecialist({ id: "" }, dialog, context),
            { v2AssistantReset: "" },
          ),
        ];
  if (category === "custom") {
    nodes.push(heading("Мои асистенти"));
    if (!custom) nodes.push(note("Личните асистенти не можаха да се заредят."));
    else
      for (const item of filterSpecialists(custom, query)) {
        nodes.push(
          sheetRow(
            item.label,
            "Лична консултантска роля",
            "fa-user-pen",
            () => selectSpecialist(item, dialog, context),
            { v2Specialist: item.id },
          ),
        );
        if (globalThis.SynchronUi?.removeCustomAssistant)
          nodes.push(
            sheetButton(`Изтрий ${item.label}`, "fa-trash", async () => {
              if (
                !globalThis.confirm(
                  "Да изтрия ли указанията на този личен асистент?",
                )
              )
                return;
              if (
                await globalThis.SynchronUi.removeCustomAssistant(item.rawId)
              ) {
                custom = custom.filter((saved) => saved.rawId !== item.rawId);
                renderList(container, items, query, category, dialog, context);
              } else
                container.append(
                  note(
                    "Изтриването не е потвърдено. Опитай отново след обновяване.",
                  ),
                );
            }),
          );
      }
    nodes.push(
      sheetButton(
        "Нов мой асистент",
        "fa-plus",
        () => {
          dialog.close();
          context.closeMobileMenu?.();
          document.dispatchEvent(
            new CustomEvent("novarium:new-custom-assistant"),
          );
        },
        { v2CustomNew: "" },
      ),
    );
    container.replaceChildren(...nodes);
    return;
  }
  if (category !== "all" && dialog.dataset.advisorOnly !== "true") {
    const available = skills.filter(
      (skill) =>
        !query.trim() ||
        [skill.title, skill.description, skill.specialist].some((value) =>
          String(value || "")
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
        ),
    );
    nodes.push(heading("Изпълними умения"));
    if (!personal)
      nodes.push(
        note(
          "Изпълнимите умения още не са достъпни или не могат да бъдат проверени. Можеш да избереш консултант за разговор.",
        ),
      );
    else if (!available.length)
      nodes.push(note("Няма умения за това търсене."));
    for (const skill of available) {
      const card = el("article", "", "v2-skill-card");
      card.dataset.v2PersonalSkill = skill.id;
      card.append(
        el("h4", String(skill.title)),
        el("p", String(skill.description || "")),
        el(
          "p",
          `Инструменти: ${Array.isArray(skill.tools) ? skill.tools.join(", ") : "Не са потвърдени"}`,
        ),
        el("p", `Резултат: ${skill.artifactType || "Не е указан"}`),
        el(
          "p",
          `Цена: ${skillExecutable(skill) ? "0 единици" : "Не е потвърдена"}`,
        ),
        el("p", skillReadiness(skill), "v2-skill-status"),
      );
      const actions = el("div", "", "v2-skill-actions");
      const form = el("div");
      const start = sheetButton(
        dialog.dataset.avatarTaskMode === "true"
          ? "Подготви лична задача"
          : "Започни задача",
        "fa-play",
        () =>
          renderSkillForm(skill, form, {
            ...context,
            avatarTaskMode: dialog.dataset.avatarTaskMode === "true",
            workerConfigured: personal?.workerConfigured,
            close: () => dialog.close(),
          }),
      );
      start.disabled = !skillExecutable(skill);
      const settings = sheetButton("Настройки", "fa-sliders", () => {
        dialog.close();
        context.closeMobileMenu?.();
        document.getElementById("brandAccountBtn")?.click();
      });
      actions.append(start, settings);
      card.append(actions, form);
      nodes.push(card);
    }
    if (category === "personal") {
      nodes.push(
        note("Специална задача в отделна среда: Claude може да върне готови файлове. Използването е по избор и за потребители струва 10 единици; не стартира при отваряне."),
        sheetButton("Специална задача с Claude · 10 единици", "fa-file-export", () => {
          dialog.close();
          context.closeMobileMenu?.();
          context.dispatch("novarium:claude-work");
        }),
      );
      container.replaceChildren(...nodes);
      return;
    }
  }
  nodes.push(
    heading(
      query.trim() || category === "all"
        ? "Консултанти"
        : "Основни консултанти",
    ),
  );
  // Category-first: show only the top eight initially, then a deliberate
  // choice of All, or search across every role.
  const selected =
    query.trim() || category === "all"
      ? filtered
      : partitionSpecialists(filtered).top;
  if (!selected.length)
    nodes.push(note("Няма намерен консултант за това търсене."));
  let marketButtonShown = false;
  for (const item of selected) {
    const icon =
      typeof item?.icon === "string" && item.icon.startsWith("fa-")
        ? item.icon
        : "fa-user-tie";
    const detail = [
      formatToolsDetail(item),
      "Консултира в чат; изпълнение на задача не е потвърдено.",
    ]
      .filter(Boolean)
      .join(" · ");
    nodes.push(
      sheetRow(
        String(item?.label || item?.id || "Консултант"),
        detail,
        icon,
        () => selectSpecialist(item, dialog, context),
        { v2Specialist: String(item?.id || "") },
      ),
    );
    const notice = specialistDisclaimer(item?.id);
    if (notice) {
      nodes.push(note(notice.text, { v2SpecialistNotice: item.id }));
      if (!marketButtonShown) {
        marketButtonShown = true;
        nodes.push(
          sheetButton(
            notice.marketplaceCta,
            "fa-store",
            () => {
              dialog.close();
              context?.closeMobileMenu?.();
              context?.dispatch?.("novarium:services");
            },
            { v2SpecialistMarket: item.id },
          ),
        );
      }
    }
  }
  container.replaceChildren(...nodes);
}

function parkDotBridge() {
  const panel = document.getElementById("dotBridgePanel");
  const parking = document.getElementById("dotBridgeParking");
  if (panel && parking && panel.parentElement !== parking) parking.append(panel);
}
function showDotBridge(slot, skillsOnly) {
  const panel = document.getElementById("dotBridgePanel");
  const owner = document.body.dataset.userRole === "owner" && !document.getElementById("appShell")?.hidden;
  slot.hidden = !skillsOnly || !owner || !panel;
  if (!slot.hidden) slot.append(panel);
  else parkDotBridge();
}

function build(context) {
  const dialog = createSheet("Асистенти и умения");
  const search = document.createElement("input");
  search.type = "search";
  search.className = "v2-sheet-search";
  search.placeholder = "Търси асистент или умение…";
  search.setAttribute("aria-label", "Търси асистент или умение");
  const category = el("select", "", "v2-skill-select");
  category.setAttribute("aria-label", "Категория асистенти");
  category.dataset.v2SpecialistCategory = "";
  for (const [value, label] of Object.entries(CATEGORIES)) {
    const option = el("option", label);
    option.value = value;
    category.append(option);
  }
  const list = document.createElement("div");
  list.className = "v2-sheet-list";
  list.dataset.v2SpecialistsList = "";
  list.setAttribute("aria-live", "polite");
  const render = () => {
    if (cachedItems)
      renderList(
        list,
        cachedItems,
        search.value,
        category.value,
        dialog,
        context,
      );
  };
  search.addEventListener("input", render);
  category.addEventListener("change", render);
  const dotSlot = el("section");
  dotSlot.dataset.v2DotSlot = "";
  dotSlot.hidden = true;
  dialog.append(heading("Асистенти и умения"), search, category, list, dotSlot);
  const shell = document.getElementById("appShell");
  if (shell)
    new MutationObserver(() => {
      if (!shell.hidden) return;
      generation++;
      cachedItems = null;
      personal = null;
      custom = null;
      search.value = "";
      list.replaceChildren();
      parkDotBridge();
      dotSlot.hidden = true;
      dialog.close();
    }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  return dialog;
}

export function open(context, { fetchImpl, avatarTaskMode = false, skillsOnly = false, advisorOnly = false } = {}) {
  if (!sheet) sheet = build(context);
  const list = sheet.querySelector("[data-v2-specialists-list]");
  sheet.dataset.avatarTaskMode = String(avatarTaskMode);
  sheet.dataset.skillsOnly = String(skillsOnly);
  sheet.dataset.advisorOnly = String(advisorOnly);
  showDotBridge(sheet.querySelector("[data-v2-dot-slot]"), skillsOnly);
  const title = avatarTaskMode || skillsOnly ? "Асистенти · изпълними умения" : advisorOnly ? "Специалисти · консултации" : "Асистенти и умения";
  sheet.setAttribute("aria-label", title);
  sheet.querySelector(".v2-sheet-heading").textContent = title;
  const search = sheet.querySelector('input[type="search"]');
  const category = sheet.querySelector("[data-v2-specialist-category]");
  // Never reuse another session's catalogue/job state or late response.
  cachedItems = null;
  personal = null;
  custom = null;
  search.value = "";
  category.value = avatarTaskMode || skillsOnly ? "personal" : "popular";
  category.hidden = avatarTaskMode || skillsOnly;
  const personalOption = category.querySelector('option[value="personal"]');
  personalOption.disabled = advisorOnly;
  personalOption.hidden = advisorOnly;
  const work = ++generation;
  list.replaceChildren(note("Зареждам асистентите…"));
  show(sheet);
  const fetchCustom = async () => {
    try {
      const response = await (fetchImpl || globalThis.fetch)("/api/library", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) return null;
      const data = await response.json();
      return Array.isArray(data?.assistants)
        ? data.assistants
            .filter(
              (item) =>
                typeof item.id === "string" && typeof item.name === "string",
            )
            .map((item) => ({
              id: `custom:${item.id}`,
              rawId: item.id,
              label: item.name,
              icon: "fa-user-pen",
            }))
        : null;
    } catch {
      return null;
    }
  };
  return Promise.all([
    avatarTaskMode || skillsOnly ? Promise.resolve(null) : fetchSpecialists(fetchImpl),
    advisorOnly ? Promise.resolve(null) : readPersonalSkills(fetchImpl),
    avatarTaskMode || skillsOnly ? Promise.resolve(null) : fetchCustom(),
  ]).then(([items, data, own]) => {
    if (work !== generation) return sheet;
    personal = data;
    custom = own;
    if (!items && !data && !own) {
      list.replaceChildren(
        note("Не можах да заредя асистентите. Затвори и опитай отново."),
      );
      return sheet;
    }
    cachedItems = items || [];
    renderList(list, cachedItems, search.value, category.value, sheet, context);
    return sheet;
  });
}
