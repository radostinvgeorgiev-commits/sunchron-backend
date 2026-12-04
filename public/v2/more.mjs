// "Още" for the v2 shell (app-v2.js), loaded only when the tab is first
// pressed. A sheet from the bottom with the other sections, the four themes,
// Старши режим and the way back to the classic look. Every entry fires an
// event the app already handles, so nothing here duplicates a module.

const SECTIONS = [
  { label: "Общност", icon: "fa-people-group", event: "novarium:community" },
  { label: "Пазар", icon: "fa-store", event: "novarium:market" },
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

function button(label, icon, onClick, extra = {}) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "v2-sheet-item";
  Object.assign(item.dataset, extra);
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${icon}`;
  glyph.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.textContent = label;
  item.append(glyph, text);
  item.addEventListener("click", onClick);
  return item;
}

function heading(text) {
  const title = document.createElement("h3");
  title.className = "v2-sheet-heading";
  title.textContent = text;
  return title;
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

function build(context) {
  const dialog = document.createElement("dialog");
  dialog.className = "v2-sheet";
  dialog.setAttribute("aria-label", "Още");

  const close = document.createElement("button");
  close.type = "button";
  close.className = "v2-sheet-close";
  close.setAttribute("aria-label", "Затвори");
  close.textContent = "✕";
  close.addEventListener("click", () => dialog.close());

  const list = document.createElement("div");
  list.className = "v2-sheet-list";
  for (const section of SECTIONS) {
    list.append(
      button(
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
    button("Всички менюта", "fa-bars", () => {
      dialog.close();
      document.getElementById("mobileMenuBtn")?.click();
    }),
  );

  dialog.append(
    close,
    heading("Още"),
    list,
    heading("Изглед"),
    themeChoices(),
    seniorSwitch(),
    button("Класически изглед", "fa-rotate-left", () => context.setClassic(), {
      v2Classic: "",
    }),
  );
  // A tap on the dimmed area outside the sheet closes it.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  document.body.append(dialog);
  return dialog;
}

export function open(context) {
  if (!sheet) sheet = build(context);
  const senior = sheet.querySelector("[data-v2-senior]");
  if (senior && globalThis.NovariumTheme)
    senior.checked = globalThis.NovariumTheme.isSeniorMode();
  if (!sheet.open) sheet.showModal();
  return sheet;
}
