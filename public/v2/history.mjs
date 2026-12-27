// "История" sheet: shows the existing conversation search and list in a clean
// dialog so the person can switch or search chats without a sidebar drawer.
import { createSheet, heading, show } from "./sheet.mjs";

let sheet = null;
let body = null;

function build() {
  const dialog = createSheet("История на разговорите");
  body = document.createElement("div");
  body.className = "v2-history-sheet-body";
  body.addEventListener("click", (event) => {
    // app.js renders button.conversation[data-session-id], not
    // .conversation-item. Its own delegated click handler remains intact.
    const choice = event.target.closest("button[data-session-id]");
    // The existing list handler synchronously replaces its children when
    // opening a conversation. The click's original dispatch path remains
    // valid even after the clicked button is detached from the list.
    const list = body.querySelector("#conversationList");
    if (choice && list && event.composedPath().includes(list)) dialog.close();
  });

  dialog.append(heading("История на разговорите"), body);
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
