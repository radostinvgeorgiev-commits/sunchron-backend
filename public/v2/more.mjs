// "Още" for the v2 shell (app-v2.js), loaded only when the tab is first
// pressed: the other sections, the four themes, Старши режим and the way back
// to the classic look. Every entry fires an event the app already handles.
import { createSheet, heading, sheetButton, show } from "./sheet.mjs";

const SCREENS = [
  {
    label: "Специалисти (30) · Скилове",
    icon: "fa-user-tie",
    sheet: "specialists",
  },
  {
    label: "Търсене в моите неща",
    icon: "fa-magnifying-glass",
    sheet: "search",
  },
  { label: "Център за доверие", icon: "fa-shield-halved", sheet: "trust" },
];

const SECTIONS = [
  { label: "Пазар", icon: "fa-store", event: "novarium:market" },
  {
    label: "Услуги",
    icon: "fa-screwdriver-wrench",
    event: "novarium:services",
  },
  { label: "Каузи", icon: "fa-hand-holding-heart", event: "novarium:causes" },
  {
    label: "Моите файлове",
    icon: "fa-folder-open",
    event: "novarium:knowledge-files",
  },
  {
    label: "Търси в интернет",
    icon: "fa-magnifying-glass",
    event: "novarium:web-search",
  },
];

let sheet = null;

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

function build(context) {
  const dialog = createSheet("Още");
  const list = document.createElement("div");
  list.className = "v2-sheet-list";
  // Screens of their own, each loaded only when pressed.
  for (const screen of SCREENS) {
    list.append(
      sheetButton(
        screen.label,
        screen.icon,
        () => {
          dialog.close();
          context.closeMobileMenu();
          context.openSheet(screen.sheet);
        },
        { v2Sheet: screen.sheet },
      ),
    );
  }
  for (const section of SECTIONS) {
    list.append(
      sheetButton(
        section.label,
        section.icon,
        () => {
          dialog.close();
          context.closeMobileMenu();
          context.dispatch(section.event);
        },
        { v2Event: section.event },
      ),
    );
  }
  list.append(
    sheetButton("Всички менюта", "fa-bars", () => {
      dialog.close();
      document.getElementById("mobileMenuBtn")?.click();
    }),
  );
  dialog.append(
    heading("Още"),
    list,
    heading("Изглед"),
    themeChoices(),
    seniorSwitch(),
    sheetButton(
      "Класически изглед",
      "fa-rotate-left",
      () => context.setClassic(),
      {
        v2Classic: "",
      },
    ),
  );
  return dialog;
}

export function open(context) {
  if (!sheet) sheet = build(context);
  const senior = sheet.querySelector("[data-v2-senior]");
  if (senior && globalThis.NovariumTheme)
    senior.checked = globalThis.NovariumTheme.isSeniorMode();
  return show(sheet);
}
