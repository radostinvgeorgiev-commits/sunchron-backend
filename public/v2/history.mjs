// "История" sheet: shows the existing conversation search and list in a clean
// dialog so the person can switch or search chats without a sidebar drawer.
import { createSheet, heading, sheetButton, show } from "./sheet.mjs";

let sheet = null;
let body = null;

function build() {
  const dialog = createSheet("История на разговорите");
  const actions = document.createElement("div");
  actions.className = "v2-sheet-list";
  actions.append(
    sheetButton("Нов разговор", "fa-pen-to-square", () => {
      dialog.close();
      document.getElementById("newChatBtn")?.click();
    }),
  );

  body = document.createElement("div");
  body.className = "v2-history-sheet-body";
  body.addEventListener("click", (event) => {
    if (event.target.closest(".conversation-item") && !event.target.closest("button[data-action]")) {
      dialog.close();
    }
  });

  dialog.append(heading("История на разговорите"), actions, body);
  return dialog;
}

export function open() {
  if (!sheet) sheet = build();
  const search = document.getElementById("conversationSearch");
  const list = document.getElementById("conversationList");
  if (search) {
    search.hidden = false;
    if (search.parentElement !== body) body.append(search);
  }
  if (list && list.parentElement !== body) {
    body.append(list);
  }
  return show(sheet);
}
