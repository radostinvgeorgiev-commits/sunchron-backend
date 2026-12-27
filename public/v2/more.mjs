// On-demand secondary destinations. Day and People have their own primary tabs.
import { createSheet, heading, sheetButton, show } from "./sheet.mjs";

const MEMORY_MEDIA = [
  { label: "Библиотека", icon: "fa-book", event: "novarium:knowledge-files" },
  { label: "Канали", icon: "fa-circle-play", sheet: "people", section: "channels" },
  { label: "Памет", icon: "fa-brain", clickId: "memoryBtn" },
  { label: "Моите данни", icon: "fa-shield-halved", clickId: "myDataBtn" },
  { label: "Телевизия и Радио", icon: "fa-tv", clickId: "televisionBtn" },
  { label: "Снимки", icon: "fa-image", event: "novarium:draw-image" },
  { label: "Запис от среща", icon: "fa-microphone-lines", event: "novarium:meeting" },
];

const SERVICES = [
  { label: "Сравни модели", icon: "fa-scale-balanced", event: "novarium:blind-compare" },
  { label: "Пазар и услуги", icon: "fa-store", event: "novarium:market" },
  { label: "Добавки", icon: "fa-puzzle-piece", clickId: "sidebarPluginsBtn" },
  { label: "Каузи (80%)", icon: "fa-hand-holding-heart", event: "novarium:causes" },
  { label: "Дневна викторина", icon: "fa-star", event: "novarium:daily-quiz" },
  { label: "Търси в интернет", icon: "fa-magnifying-glass", event: "novarium:web-search" },
  { label: "Браузър", icon: "fa-globe", clickId: "webPanelBtn" },
  { label: "Център за доверие", icon: "fa-shield-halved", sheet: "trust" },
];

const OWNER_TOOLS = [
  { label: "Асистенти / Работа", icon: "fa-briefcase", href: "/owner" },
  { label: "Контролен панел", icon: "fa-sliders", href: "/panel" },
  { label: "Проекти", icon: "fa-folder-tree", clickId: "projectsMenuBtn" },
  { label: "Код", icon: "fa-code", clickId: "codeMenuBtn" },
  { label: "Работен център", icon: "fa-table-cells-large", clickId: "workCenterBtn" },
  { label: "Работа / Чат", icon: "fa-briefcase", clickId: "workModeToolbarBtn" },
  { label: "Активност", icon: "fa-chart-column", clickId: "activityBtn" },
];

// Account, connections, themes, senior mode and logout stay in the logo menu.
const ACCOUNT = [
  { label: "Моят аватар", icon: "fa-user-astronaut", event: "novarium:avatar-profile" },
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

export function isWorkCenterSite(hostname = globalThis.location?.hostname) {
  return /^(?:(?:www\.)?cloudaicore\.com|localhost|127\.0\.0\.1|\[::1\])\.?$/iu.test(String(hostname || ""));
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
            context.openSheet(item.sheet, ...(item.section ? [item.section] : []));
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
  ownerSection = !isWorkCenterSite()
    ? null
    : buildGroup("Проекти & Код", OWNER_TOOLS, dialog, context);
  dialog.append(
    buildGroup("Асистенти", [{ label: "Асистенти и умения", icon: "fa-user-tie", sheet: "specialists" }], dialog, context),
    buildGroup("Пазар, Добавки & Каузи", SERVICES, dialog, context),
    buildGroup("Памет & Медия", MEMORY_MEDIA, dialog, context),
    ...(ownerSection ? [ownerSection] : []),
    buildGroup("Аватар & Помощ", ACCOUNT, dialog, context),
  );
  new MutationObserver(refreshOwnerSection).observe(document.body, { attributes: true, attributeFilter: ["data-user-role"] });
  const shell = document.getElementById("appShell");
  if (shell) new MutationObserver(() => { if (shell.hidden) { if (ownerSection) ownerSection.hidden = true; dialog.close(); } }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  return dialog;
}

function refreshOwnerSection() {
  if (ownerSection) {
    const ownerBtn = document.getElementById("projectsMenuBtn");
    ownerSection.hidden = document.body.dataset.userRole !== "owner" || !ownerBtn || ownerBtn.hidden;
  }
}

export function open(context) {
  if (!sheet) sheet = build(context);
  refreshOwnerSection();
  return show(sheet);
}
