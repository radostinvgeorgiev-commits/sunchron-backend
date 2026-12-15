// "Още" — one hub for the sections and tools that have no button of their
// own. The account, the themes and Режим за възрастни are in the NovariumAI
// menu (top left); Аватар, История and Специалисти are on the composer;
// Търсене, Библиотека (Моите файлове) and Връзки are main buttons of the left
// bar. RADKO 15.12: „Услуги“ stood in three places for different things, so
// this hub is „Още“ and „Услуги“ is only the tab of the Пазар.
import { createSheet, heading, sheetButton, show } from "./sheet.mjs";

const EVERYDAY = [
  { label: "Моят ден", icon: "fa-sun", sheet: "day" },
  { label: "Моята седмица", icon: "fa-calendar-week", event: "novarium:weekly-plan" },
  { label: "Задачи и напомняния", icon: "fa-list-check", clickId: "focusBtn" },
  { label: "Рутини", icon: "fa-repeat", event: "novarium:routines" },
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
  { label: "Моите данни", icon: "fa-shield-halved", clickId: "myDataBtn" },
  { label: "Телевизия и Радио", icon: "fa-tv", clickId: "televisionBtn" },
  { label: "Снимки", icon: "fa-image", event: "novarium:draw-image" },
  { label: "Запис от среща", icon: "fa-microphone-lines", event: "novarium:meeting" },
];

const SERVICES = [
  { label: "Пазар и услуги", icon: "fa-store", event: "novarium:market" },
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

// Профил, Планове, Поверителност, Изход, the themes and Режим за възрастни
// live in the NovariumAI menu (top left) only; the composer row already has
// Аватар, История and Плъгини (RADKO 14.12: „дублиращите ги махни“).
const ACCOUNT = [
  { label: "Свързани AI асистенти", icon: "fa-link", clickId: "connectionsBtn" },
  { label: "Публичен линк", icon: "fa-link", event: "novarium:avatar-link" },
  { label: "Помощ и връзки", icon: "fa-circle-question", href: "/help" },
];

let sheet = null;
let ownerSection = null;

// novariumai.com is the clean site for customers: the owner's tools above
// are shown only on the work center, cloudaicore.com, and on a local copy
// (РАДКО, 14.12.2026).
export function isCustomerSite(hostname = globalThis.location?.hostname) {
  return /^(?:www\.)?novariumai\.com\.?$/iu.test(String(hostname || ""));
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
  const dialog = createSheet("Още");
  ownerSection = isCustomerSite()
    ? null
    : buildGroup("Проекти & Код", OWNER_TOOLS, dialog, context);
  dialog.append(
    buildGroup("Пазар, Добавки & Каузи", SERVICES, dialog, context),
    buildGroup("Ежедневие & Задачи", EVERYDAY, dialog, context),
    buildGroup("Хора & Комуникация", PEOPLE, dialog, context),
    buildGroup("Памет & Медия", MEMORY_MEDIA, dialog, context),
    ...(ownerSection ? [ownerSection] : []),
    buildGroup("Аватар & Помощ", ACCOUNT, dialog, context),
  );
  return dialog;
}

export function open(context) {
  if (!sheet) sheet = build(context);
  if (ownerSection) {
    const ownerBtn = document.getElementById("projectsMenuBtn");
    ownerSection.hidden = !ownerBtn || ownerBtn.hidden;
  }
  return show(sheet);
}
