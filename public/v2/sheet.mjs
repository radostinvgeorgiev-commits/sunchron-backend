// Shared pieces of the v2 bottom sheets ("Моят ден", "Хора", "Още"). Every
// sheet is a <dialog> that slides up from the bottom; text is always set with
// textContent, never as HTML.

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

export function createSheet(label) {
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
  if (!dialog.open) dialog.showModal();
  return dialog;
}
