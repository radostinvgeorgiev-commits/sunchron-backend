// On-demand secondary destinations. Day and People have their own primary tabs.
import { createSheet, heading, sheetButton, show } from "./sheet.mjs";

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
  { label: "Табло и асистенти", icon: "fa-briefcase", href: "/owner", ownerRailShortcut: true },
  { label: "Проекти", icon: "fa-folder-tree", clickId: "projectsMenuBtn", ownerRailShortcut: true },
  { label: "Код", icon: "fa-code", clickId: "codeMenuBtn" },
  { label: "Работен център и връзки", icon: "fa-table-cells-large", clickId: "workCenterBtn" },
  { label: "Работа / Чат", icon: "fa-briefcase", clickId: "workModeToolbarBtn" },
  { label: "Система", icon: "fa-gear", clickId: "systemConfigurationBtn" },
  { label: "Активност", icon: "fa-chart-column", clickId: "activityBtn" },
  { label: "Разширен контролен панел", icon: "fa-sliders", href: "/panel" },
];

// Account, connections, themes, senior mode and logout stay in the logo menu.
const ACCOUNT = [
  { label: "Аватар", icon: "fa-user-astronaut", sheet: "avatar" },
  { label: "Помощ и връзки", icon: "fa-circle-question", href: "/help" },
];

let sheet = null;
let ownerSection = null;
let ownerToolsSheet = null;
let avatarSheet = null;
let memorySheet = null;
const AVATAR = [
  { label: "Асистенти", icon: "fa-list-check", sheet: "specialists", options: { skillsOnly: true } },
  { label: "Специалисти", icon: "fa-user-tie", sheet: "specialists", options: { advisorOnly: true } },
  { label: "Добавки и плъгини", icon: "fa-puzzle-piece", clickId: "sidebarPluginsBtn" },
  { label: "Настройки на аватара", icon: "fa-user-astronaut", event: "novarium:avatar-profile" },
];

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
        { ...dataset, ...(item.ownerRailShortcut ? { ownerRailShortcut: "" } : {}), ...(item.clickId === "inboxBtn" ? { memoryInboxShortcut: "" } : {}) },
      ),
    );
  }
}

function buildGroup(title, items, dialog, context) {
  const wrap = document.createElement("div");
  wrap.className = "v2-services-group";
  const list = document.createElement("div");
  list.className = "v2-sheet-list v2-more-grid";
  appendItems(list, items, dialog, context);
  wrap.append(heading(title), list);
  return wrap;
}

function build(context) {
  const dialog = createSheet("Още");
  ownerSection = !isWorkCenterSite()
    ? null
    : buildGroup("Собственик", [{ label: "Работа", icon: "fa-briefcase", sheet: "ownerTools" }], dialog, context);
  if (ownerSection) ownerSection.classList.add("nv-owner-mobile-only");
  const memoryGroup = buildGroup("Данни", [{label: "Памет", icon: "fa-brain", sheet: "memory"}], dialog, context);
  memoryGroup.classList.add("nv-memory-hub-group");
  dialog.append(
    ...(ownerSection ? [ownerSection] : []),
    memoryGroup,
    buildGroup("Инструменти", WORK_TOOLS, dialog, context),
    buildGroup("Аватар и помощ", ACCOUNT, dialog, context),
  );
  new MutationObserver(refreshOwnerSection).observe(document.body, { attributes: true, attributeFilter: ["data-user-role"] });
  const shell = document.getElementById("appShell");
  if (shell) new MutationObserver(() => { if (shell.hidden) { if (ownerSection) ownerSection.hidden = true; dialog.close(); } }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  return dialog;
}

function refreshOwnerSection() {
  if (ownerSection) {
    ownerSection.hidden = !ownerAllowed();
  }
}

export function open(context) {
  if (!sheet) sheet = build(context);
  refreshOwnerSection();
  return show(sheet);
}

function ownerAllowed() {
  const button = document.getElementById("projectsMenuBtn");
  return isWorkCenterSite() && document.body.dataset.userRole === "owner"
    && !document.getElementById("appShell")?.hidden && button?.hidden === false;
}

export function openOwnerTools(context) {
  if (!ownerAllowed()) return;
  if (!ownerToolsSheet) {
    ownerToolsSheet = createSheet("Контролен център");
    const group = buildGroup("Работа и система", OWNER_TOOLS, ownerToolsSheet, context);
    group.classList.add("nv-owner-tools");
    ownerToolsSheet.append(group);
    const refresh = () => { if (!ownerAllowed()) ownerToolsSheet.close(); };
    new MutationObserver(refresh).observe(document.body, { attributes: true, attributeFilter: ["data-user-role"] });
    new MutationObserver(refresh).observe(document.getElementById("appShell"), { attributes: true, attributeFilter: ["hidden"] });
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
