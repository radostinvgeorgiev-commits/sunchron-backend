// "Услуги" — single unified hub containing every section, tool, setting,
// theme and account action in NovariumAI, replacing both the old bottom bar
// and the slide-out sidebar menu.
import { createSheet, heading, sheetButton, show } from "./sheet.mjs";

const EVERYDAY = [
  { label: "Моят ден", icon: "fa-sun", sheet: "day" },
  { label: "Моята седмица", icon: "fa-calendar-week", event: "novarium:weekly-plan" },
  { label: "Задачи и напомняния", icon: "fa-list-check", clickId: "focusBtn" },
  { label: "Рутини", icon: "fa-repeat", event: "novarium:routines" },
  { label: "История на разговорите", icon: "fa-clock-rotate-left", sheet: "history" },
];

const PEOPLE = [
  { label: "Хора", icon: "fa-user-group", sheet: "people" },
  { label: "Социална мрежа", icon: "fa-users", event: "novarium:community" },
  { label: "Съобщения и Видео", icon: "fa-comments", event: "novarium:dm" },
  { label: "Входящи", icon: "fa-inbox", clickId: "inboxBtn" },
  { label: "Сравни модели", icon: "fa-scale-balanced", event: "novarium:blind-compare" },
];

const MEMORY_MEDIA = [
  { label: "Памет", icon: "fa-brain", clickId: "memoryBtn" },
  { label: "Моите файлове", icon: "fa-folder-open", event: "novarium:knowledge-files" },
  { label: "Търсене в моите неща", icon: "fa-magnifying-glass", sheet: "search" },
  { label: "Моите данни", icon: "fa-shield-halved", clickId: "myDataBtn" },
  { label: "Телевизия и Радио", icon: "fa-tv", clickId: "televisionBtn" },
  { label: "Снимки", icon: "fa-image", event: "novarium:draw-image" },
  { label: "Запис от среща", icon: "fa-microphone-lines", event: "novarium:meeting" },
];

const SERVICES = [
  { label: "Плъгини (33) · Скилове", icon: "fa-wand-magic-sparkles", sheet: "specialists" },
  { label: "Услуги", icon: "fa-screwdriver-wrench", event: "novarium:services" },
  { label: "Пазар", icon: "fa-store", event: "novarium:market" },
  { label: "Добавки", icon: "fa-puzzle-piece", clickId: "sidebarPluginsBtn" },
  { label: "Каузи (80%)", icon: "fa-hand-holding-heart", event: "novarium:causes" },
  { label: "Дневна викторина", icon: "fa-star", event: "novarium:daily-quiz" },
  { label: "Търси в интернет", icon: "fa-magnifying-glass", event: "novarium:web-search" },
  { label: "Браузър", icon: "fa-globe", clickId: "webPanelBtn" },
  { label: "Център за доверие", icon: "fa-shield-halved", sheet: "trust" },
];

const OWNER_TOOLS = [
  { label: "Контролен панел", icon: "fa-sliders", href: "/panel" },
  { label: "Проекти", icon: "fa-folder-tree", clickId: "projectsMenuBtn" },
  { label: "Код", icon: "fa-code", clickId: "codeMenuBtn" },
  { label: "Работен център", icon: "fa-table-cells-large", clickId: "workCenterBtn" },
  { label: "Активност", icon: "fa-chart-column", clickId: "activityBtn" },
];

const ACCOUNT = [
  { label: "Моят аватар", icon: "fa-user-astronaut", event: "novarium:avatar-profile" },
  { label: "Публичен линк", icon: "fa-link", event: "novarium:avatar-link" },
  { label: "Профил", icon: "fa-user", clickId: "profileStatusBtn" },
  { label: "Планове", icon: "fa-wallet", href: "/plans" },
  { label: "Поверителност", icon: "fa-shield-halved", href: "/privacy" },
  { label: "Помощ и връзки", icon: "fa-circle-question", href: "/help" },
  { label: "Изход", icon: "fa-arrow-right-from-bracket", clickId: "sidebarLogoutBtn" },
];

let sheet = null;
let ownerSection = null;

// novariumai.com is the clean site for customers: the owner's tools above
// are shown only on the work center, cloudaicore.com, and on a local copy
// (РАДКО, 14.12.2026).
export function isCustomerSite(hostname = globalThis.location?.hostname) {
  return /^(?:www\.)?novariumai\.com\.?$/iu.test(String(hostname || ""));
}

function themeChoices() {
  const theme = globalThis.NovariumTheme;
  const group = document.createElement("div");
  group.className = "v2-sheet-themes";
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "Тема");
  if (!theme) return group;
  const sync = () => {
    for (const option of group.children) {
      option.setAttribute(
        "aria-checked",
        String(option.dataset.theme === theme.getTheme()),
      );
    }
  };
  for (const { id, label } of theme.listThemes()) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "v2-theme";
    option.setAttribute("role", "radio");
    option.dataset.theme = id;
    option.textContent = label;
    option.addEventListener("click", () => {
      theme.setTheme(id);
      sync();
    });
    group.append(option);
  }
  sync();
  return group;
}

function seniorSwitch() {
  const theme = globalThis.NovariumTheme;
  const label = document.createElement("label");
  label.className = "v2-sheet-switch";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.dataset.v2Senior = "";
  input.checked = Boolean(theme?.isSeniorMode());
  input.disabled = !theme;
  input.addEventListener("change", () => theme?.setSeniorMode(input.checked));
  const text = document.createElement("span");
  text.textContent = "Старши режим — по-едър текст и бутони";
  label.append(input, text);
  return label;
}

function appendItems(container, items, dialog, context) {
  for (const item of items) {
    const dataset = item.sheet
      ? { v2Sheet: item.sheet }
      : item.event
        ? { v2Event: item.event }
        : {};
    container.append(
      sheetButton(
        item.label,
        item.icon,
        () => {
          dialog.close();
          context.closeMobileMenu();
          if (item.sheet) {
            context.openSheet(item.sheet);
          } else if (item.event) {
            context.dispatch(item.event);
          } else if (item.clickId) {
            document.getElementById(item.clickId)?.click();
          } else if (item.href) {
            globalThis.location.assign(item.href);
          }
        },
        dataset,
      ),
    );
  }
}

function buildGroup(title, items, dialog, context) {
  const wrap = document.createElement("div");
  wrap.className = "v2-services-group";
  const list = document.createElement("div");
  list.className = "v2-sheet-list";
  appendItems(list, items, dialog, context);
  wrap.append(heading(title), list);
  return wrap;
}

function build(context) {
  const dialog = createSheet("Услуги");
  ownerSection = isCustomerSite()
    ? null
    : buildGroup("Проекти & Код", OWNER_TOOLS, dialog, context);
  dialog.append(
    buildGroup("Услуги, Пазар & Плъгини", SERVICES, dialog, context),
    buildGroup("Ежедневие & Задачи", EVERYDAY, dialog, context),
    buildGroup("Хора & Комуникация", PEOPLE, dialog, context),
    buildGroup("Памет, Файлове & Медия", MEMORY_MEDIA, dialog, context),
    ...(ownerSection ? [ownerSection] : []),
    buildGroup("Профил & Акаунт", ACCOUNT, dialog, context),
    heading("Изглед"),
    themeChoices(),
    seniorSwitch(),
  );
  return dialog;
}

export function open(context) {
  if (!sheet) sheet = build(context);
  if (ownerSection) {
    const ownerBtn = document.getElementById("projectsMenuBtn");
    ownerSection.hidden = !ownerBtn || ownerBtn.hidden;
  }
  const senior = sheet.querySelector("[data-v2-senior]");
  if (senior && globalThis.NovariumTheme)
    senior.checked = globalThis.NovariumTheme.isSeniorMode();
  return show(sheet);
}
