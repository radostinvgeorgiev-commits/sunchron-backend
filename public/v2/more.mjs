// On-demand secondary destinations. Day and People have their own primary tabs.
import { createSheet, createNavigationSheet, navigationText, heading, sheetButton, show } from "./sheet.mjs";
import { ownerAllowed } from "./owner-access.mjs";
export { isCustomerSite, isWorkCenterSite } from "./owner-access.mjs";

const MEMORY_DATA = [
  { label: "Запомнени факти", icon: "fa-brain", clickId: "memoryBtn" },
  { label: "Библиотека", icon: "fa-book", event: "novarium:knowledge-files" },
  { label: "Предложения за памет", icon: "fa-inbox", clickId: "inboxBtn" },
  { label: "Моите данни и доверие", icon: "fa-shield-halved", sheet: "trust" },
];
const WORK_TOOLS = [
  { label: "Браузър", icon: "fa-globe", openBrowser: true },
];

const COMMUNITY = [
  { label: "Каузи (80%)", icon: "fa-hand-holding-heart", event: "novarium:causes" },
  { label: "Дневна викторина", icon: "fa-star", event: "novarium:daily-quiz" },
];

const OWNER_TOOLS = [
  { label: "Табло и асистенти", icon: "fa-briefcase", href: "/owner" },
  { label: "Код", icon: "fa-code", clickId: "codeMenuBtn" },
  { label: "Работен център", icon: "fa-table-cells-large", clickId: "workCenterBtn" },
  { label: "Работа / Чат", icon: "fa-briefcase", clickId: "workModeToolbarBtn" },
  { label: "Система", icon: "fa-gear", clickId: "systemConfigurationBtn" },
  { label: "Активност", icon: "fa-chart-column", clickId: "activityBtn" },
  { label: "Разширен контролен панел", icon: "fa-sliders", href: "/panel" },
];

// Profile owns connection management. Its two underlying drawers remain
// unchanged, including their scopes, status and explicit disconnect actions.
const ACCOUNT = [
  { label: "Свързани приложения", icon: "fa-plug", sheet: "connections" },
  { label: "Аватар", icon: "fa-user-astronaut", sheet: "avatar" },
  { label: "Настройки на профила", icon: "fa-gear", clickId: "brandAccountBtn" },
  { label: "Помощ и връзки", icon: "fa-circle-question", href: "/help" },
];

let sheet = null;
let connectedAppsSheet = null;
let ownerToolsSheet = null;
let avatarSheet = null;
let memorySheet = null;
const AVATAR = [
  { label: "Асистенти", icon: "fa-list-check", sheet: "specialists", options: { skillsOnly: true } },
  { label: "Специалисти", icon: "fa-user-tie", sheet: "specialists", options: { advisorOnly: true } },
  { label: "Добавки и плъгини", icon: "fa-puzzle-piece", clickId: "sidebarPluginsBtn" },
  { label: "Настройки на аватара", icon: "fa-user-astronaut", event: "novarium:avatar-profile" },
];

function appendItems(container, items, dialog, context, localize) {
  for (const item of items) {
    const dataset = item.sheet
      ? { v2Sheet: item.sheet }
      : item.event
        ? { v2Event: item.event }
        : {};
    container.append(
      sheetButton(
        localize ? navigationText(item.label) : item.label,
        item.icon,
        (event) => {
          // The original click would otherwise reach the account menu's
          // outside-click listener after its synthetic logo click opens it.
          if (item.clickId === "brandAccountBtn") event.stopPropagation();
          if (dialog === ownerToolsSheet && !ownerAllowed()) { dialog.close(); return; }
          dialog.close();
          context.closeMobileMenu();
          if (item.sheet) {
            context.openSheet(item.sheet, ...(item.options ? [item.options] : item.section ? [item.section] : []));
          } else if (item.event) {
            context.dispatch(item.event);
          } else if (item.openBrowser) {
            globalThis.NovariumWebPanel?.openBrowser?.();
          } else if (item.clickId) {
            document.getElementById(item.clickId)?.click();
          } else if (item.href) {
            globalThis.location.assign(item.href);
          }
        },
        { ...dataset, ...(item.clickId === "inboxBtn" ? { memoryInboxShortcut: "" } : {}) },
      ),
    );
  }
}

function buildGroup(title, items, dialog, context, localize = false) {
  const wrap = document.createElement("div");
  wrap.className = "v2-services-group";
  const list = document.createElement("div");
  list.className = "v2-sheet-list v2-more-grid";
  appendItems(list, items, dialog, context, localize);
  wrap.append(heading(localize ? navigationText(title) : title), list);
  return wrap;
}

function build(context) {
  const dialog = createNavigationSheet("Профил");
  dialog.append(
    buildGroup("Данни", [{label: "Памет", icon: "fa-brain", sheet: "memory"}], dialog, context, true),
    buildGroup("Аватар и настройки", ACCOUNT, dialog, context, true),
    buildGroup("Инструменти", WORK_TOOLS, dialog, context, true),
  );
  const shell = document.getElementById("appShell");
  if (shell) new MutationObserver(() => { if (shell.hidden) dialog.close(); }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  return dialog;
}

export function open(context) {
  if (!sheet) sheet = build(context);
  return show(sheet);
}

export function openConnectedApps(context) {
  if (!connectedAppsSheet) {
    connectedAppsSheet = createNavigationSheet("Свързани приложения");
    connectedAppsSheet.append(buildGroup("Връзки и разрешения", [
      { label: "Инструменти и разрешения", icon: "fa-plug", clickId: "profileToolsBtn" },
      { label: "Свързани AI асистенти", icon: "fa-link", clickId: "profileConnectionsBtn" },
    ], connectedAppsSheet, context, true));
    const shell = document.getElementById("appShell");
    if (shell) new MutationObserver(() => { if (shell.hidden) connectedAppsSheet.close(); }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  }
  return show(connectedAppsSheet);
}

export function openOwnerTools(context) {
  if (!ownerAllowed()) return;
  if (!ownerToolsSheet) {
    ownerToolsSheet = createNavigationSheet("Контролен център");
    const group = buildGroup("Работа и система", OWNER_TOOLS, ownerToolsSheet, context, true);
    group.classList.add("nv-owner-tools");
    ownerToolsSheet.append(group);
    const refresh = () => { if (!ownerAllowed()) ownerToolsSheet.close(); };
    new MutationObserver(refresh).observe(document.body, { attributes: true, attributeFilter: ["data-user-role"] });
    new MutationObserver(refresh).observe(document.getElementById("appShell"), { attributes: true, attributeFilter: ["hidden"] });
    const projectControl = document.getElementById("projectsMenuBtn");
    if (projectControl) new MutationObserver(refresh).observe(projectControl, { attributes: true, attributeFilter: ["hidden"] });
  }
  return show(ownerToolsSheet);
}

export function openAvatar(context) {
  if (!avatarSheet) {
    avatarSheet = createSheet("Аватар");
    avatarSheet.append(buildGroup("Аватар", AVATAR, avatarSheet, context), buildGroup("Каузи и викторина", COMMUNITY, avatarSheet, context));
    const shell = document.getElementById("appShell");
    if (shell) new MutationObserver(() => { if (shell.hidden) avatarSheet.close(); }).observe(shell,{attributes:true,attributeFilter:["hidden"]});
  }
  return show(avatarSheet);
}

export function openMemory(context) {
  if (!memorySheet) {
    memorySheet = createSheet("Памет");
    memorySheet.append(buildGroup("Памет и данни", MEMORY_DATA, memorySheet, context));
  const inboxBadge = document.getElementById("inboxCount");
  const inboxButton = memorySheet.querySelector("[data-memory-inbox-shortcut] .v2-sheet-label");
  if (inboxBadge && inboxButton) {
    const count = document.createElement("small");
    count.className = "v2-memory-inbox-count";
    inboxButton.append(count);
    const refresh = () => {
      count.hidden = inboxBadge.hidden;
      count.textContent = inboxBadge.hidden ? "" : ` (${inboxBadge.textContent})`;
    };
    new MutationObserver(refresh).observe(inboxBadge, { attributes: true, attributeFilter: ["hidden"], childList: true, characterData: true, subtree: true });
    refresh();
  }

    const shell = document.getElementById("appShell");
    if (shell) new MutationObserver(() => { if (shell.hidden) memorySheet.close(); }).observe(shell,{attributes:true,attributeFilter:["hidden"]});
  }
  return show(memorySheet);
}
