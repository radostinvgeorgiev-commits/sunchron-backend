// Shared pieces of the v2 sheets ("Моят ден", "Хора", "Още"). On a phone or
// small tablet a sheet is a <dialog> that slides up from the bottom. On a
// computer (wider than 900px) it is a panel in the right work area instead,
// next to the chat, where public/split-screen.js mounts it (it picks up every
// body > .share-dialog) and the divider sets its width. Text is always set
// with textContent, never as HTML.

// Only authored navigation labels opt in; do not translate user content.
export function navigationText(label) {
  return globalThis.NovariumLocale?.text?.(label) ?? label;
}

export function createNavigationSheet(label) {
  const panel = createSheet(navigationText(label));
  panel.querySelector(".v2-sheet-close").setAttribute("aria-label", navigationText("Затвори"));
  return panel;
}

export function sheetButton(label, icon, onClick, data = {}) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "v2-sheet-item";
  Object.assign(item.dataset, data);
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${icon}`;
  glyph.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "v2-sheet-label";
  text.textContent = label;
  item.append(glyph, text);
  item.addEventListener("click", onClick);
  return item;
}

// A row with a second, quieter line (a person and their last message, a
// post and its author).
export function sheetRow(title, detail, icon, onClick, data = {}) {
  const item = sheetButton(title, icon, onClick, data);
  if (detail) {
    const small = document.createElement("small");
    small.className = "v2-sheet-detail";
    small.textContent = detail;
    item.querySelector(".v2-sheet-label").append(small);
  }
  return item;
}

export function heading(text) {
  const title = document.createElement("h3");
  title.className = "v2-sheet-heading";
  title.textContent = text;
  return title;
}

export function note(text, data = {}) {
  const line = document.createElement("p");
  line.className = "v2-sheet-note";
  Object.assign(line.dataset, data);
  line.textContent = text;
  return line;
}

export function isDesktop() {
  return (
    document.documentElement.dataset.ui === "v2" &&
    Boolean(globalThis.matchMedia?.("(min-width: 901px)").matches)
  );
}

// A panel for the right work area: hidden until shown, closed by hiding it,
// so split-screen.js opens and closes the area around it.
function createPanel(label) {
  const panel = document.createElement("section");
  panel.className = "share-dialog v2-panel";
  panel.hidden = true;
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", label);
  panel.close = () => {
    panel.hidden = true;
  };
  const close = document.createElement("button");
  close.type = "button";
  close.className = "v2-sheet-close share-close";
  close.setAttribute("aria-label", "Затвори");
  close.textContent = "✕";
  close.addEventListener("click", () => panel.close());
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") panel.close();
  });
  panel.append(close);
  document.body.append(panel);
  return panel;
}

export function createSheet(label) {
  if (isDesktop()) return createPanel(label);
  const dialog = document.createElement("dialog");
  dialog.className = "v2-sheet";
  dialog.setAttribute("aria-label", label);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "v2-sheet-close";
  close.setAttribute("aria-label", "Затвори");
  close.textContent = "✕";
  close.addEventListener("click", () => dialog.close());
  dialog.append(close);
  // A tap on the dimmed area outside the sheet closes it.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  document.body.append(dialog);
  return dialog;
}

export function show(dialog) {
  // Native modal sheets are exclusive. Close the prior navigation sheet
  // before opening a different route, without touching unrelated dialogs.
  for (const prior of document.querySelectorAll("dialog.v2-sheet[open]")) {
    if (prior !== dialog) prior.close();
  }
  if (dialog.localName !== "dialog") {
    // One thing at a time on the right: whatever shows there now (another
    // section, a classic window, the internal browser) closes first.
    const area = document.getElementById("workspacePanel");
    for (const other of area?.querySelectorAll(
      ":scope > .share-dialog:not([hidden]), :scope > .community-dialog:not([hidden])",
    ) || []) {
      if (other === dialog) continue;
      other.querySelector(".share-close")?.click();
      other.hidden = true;
    }
    document
      .querySelector('#nvWebPanel:not([hidden]) [data-web="close"]')
      ?.click();
    // split-screen.js watches the hidden attribute and opens the area.
    dialog.hidden = false;
    return dialog;
  }
  if (!dialog.open) dialog.showModal();
  return dialog;
}
