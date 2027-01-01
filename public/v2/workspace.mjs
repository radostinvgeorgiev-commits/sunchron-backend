// The v2 layout on a computer (wider than 900px), like a code editor with an
// agent: three columns side by side.
//   Left:   the existing sidebar, which folds with «. The four v2 sections
//           (Чат, Проекти, Моят ден, Профил) sit at its top; "История" is a folded
//           button, so the list of conversations never covers the buttons.
//   Middle: the chat, with "Моят аватар" always visible above it.
//   Right:  the work area (public/split-screen.js, width set by its divider).
//           Personal sections and the separate community open there; a link pressed in the
//           chat opens in the internal browser there (public/web-panel.js).
// The agent may also ask to open something there, but only the person opens
// it: propose() shows the request above the message box with "Отвори" and
// "Не сега", and nothing happens until "Отвори" is pressed.
// Loaded by app-v2.js only when v2 is on. Text is set with textContent only.

import { navigationText } from "./sheet.mjs";

const DESKTOP = "(min-width: 901px)";
const PANELS = Object.freeze({
  day: { label: "Моят ден", sheet: "day" },
  people: { label: "Хора", sheet: "people" },
  more: { label: "Профил", sheet: "more" },
  projects: { label: "Проекти", sheet: "projects" },
  connections: { label: "Свързани приложения", sheet: "connections" },
  media: { label: "Медия", event: "novarium:media" },
  market: { label: "Пазар", event: "novarium:market" },
});

const doc = globalThis.document;
let pending = null;

export function isDesktop() {
  return Boolean(globalThis.matchMedia?.(DESKTOP).matches);
}

function icon(name) {
  const glyph = doc.createElement("i");
  glyph.className = `fa-solid ${name}`;
  glyph.setAttribute("aria-hidden", "true");
  return glyph;
}

// The bar sits at the top of the sidebar on a computer and at the bottom of
// the screen on a phone; the same buttons move, nothing is duplicated.
function placeBar() {
  const bar = doc.querySelector(".v2-tabbar");
  const brand = doc.querySelector("#sidebar > .sidebar-brand");
  if (!bar) return;
  if (isDesktop() && brand) {
    if (bar.previousElementSibling !== brand) brand.after(bar);
    bar.setAttribute("aria-orientation", "vertical");
  } else if (bar.parentElement !== doc.body) {
    doc.body.append(bar);
    bar.removeAttribute("aria-orientation");
  }
}

// "История" becomes a button that opens and folds the list of conversations.
function foldHistory() {
  const list = doc.getElementById("conversationList");
  const section = list?.closest(".sidebar-section");
  const headingRow = section?.querySelector(".conversation-heading");
  if (!section || !headingRow || section.dataset.v2History) return;
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "v2-history-toggle";
  toggle.dataset.v2HistoryToggle = "";
  toggle.setAttribute("aria-controls", "conversationList");
  const label = doc.createElement("span");
  label.textContent = "История";
  toggle.append(icon("fa-clock-rotate-left"), label, icon("fa-chevron-down"));
  const set = (open) => {
    section.dataset.v2History = open ? "open" : "folded";
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () =>
    set(section.dataset.v2History !== "open"),
  );
  // Searching the conversations needs the list open.
  doc
    .getElementById("searchChatsBtn")
    ?.addEventListener("click", () => set(true));
  headingRow.prepend(toggle);
  set(false);
}

// A row at the top of the chat (the classic chat toolbar is hidden on a
// computer), so it is always clear who answers: the person's own avatar.
function showAvatar(context) {
  const chat = doc.getElementById("chat-container");
  if (!chat || chat.querySelector("[data-v2-avatar]")) return;
  const head = doc.createElement("div");
  head.className = "v2-chat-head";
  const chip = doc.createElement("button");
  chip.type = "button";
  chip.className = "v2-avatar-chip";
  chip.dataset.v2Avatar = "";
  chip.title = "Твоят аватар: какво помни и как отговаря";
  const label = doc.createElement("span");
  label.textContent = "Моят аватар";
  chip.append(icon("fa-user-astronaut"), label);
  chip.addEventListener("click", () =>
    context.dispatch("novarium:avatar-profile"),
  );
  head.append(chip);
  chat.prepend(head);
}

// A link the person presses in the chat opens next to it, in the internal
// browser, instead of leaving the app. Ctrl/⌘/Shift-click and the middle
// button keep their usual meaning; addresses the panel cannot show (local,
// non-HTTPS, pages of this site) open as before.
function keepLinksBeside() {
  const messages = doc.getElementById("chatMessages");
  if (!messages || messages.dataset.v2Links) return;
  messages.dataset.v2Links = "";
  messages.addEventListener(
    "click",
    (event) => {
      const link = event.target.closest?.("a[href]");
      const web = globalThis.NovariumWebPanel;
      if (
        !link ||
        !web ||
        !isDesktop() ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        link.hasAttribute("download") ||
        !web.canOpen(link.href)
      ) {
        return;
      }
      event.preventDefault();
      web.openUrl(link.href);
    },
    true,
  );
}

function openPanel(target, context) {
  if (target.url) return globalThis.NovariumWebPanel?.openUrl(target.url);
  const panel = PANELS[target.panel];
  if (panel.sheet) return context.openSheet(panel.sheet);
  context.dispatch(panel.event);
  return true;
}

function describe(request) {
  if (request?.url) {
    const web = globalThis.NovariumWebPanel;
    if (!web?.canOpen(request.url)) return null;
    const url = new URL(request.url);
    return {
      target: { url: url.href },
      label: String(request.label || url.hostname).slice(0, 120),
      detail: url.hostname,
    };
  }
  const panel = PANELS[request?.panel];
  if (!panel) return null;
  return { target: { panel: request.panel }, label: navigationText(panel.label), detail: "" };
}

function finish(answer) {
  if (!pending) return;
  const { bar, resolve } = pending;
  pending = null;
  bar.remove();
  resolve(answer);
}

// The agent asks; the person decides. Resolves true only after "Отвори".
// Unknown panels and addresses the browser may not show are refused at once.
export function propose(request, context) {
  const asked = describe(request);
  if (!asked) return Promise.resolve(false);
  finish(false); // a newer request replaces an older one
  const composer = doc.querySelector("#chat-container .composer-wrap");
  const bar = doc.createElement("div");
  bar.className = "v2-propose";
  bar.dataset.v2Propose = "";
  bar.setAttribute("role", "alertdialog");
  bar.setAttribute("aria-label", navigationText("Агентът иска да отвори нещо вдясно"));
  const text = doc.createElement("p");
  text.className = "v2-propose-text";
  const what = doc.createElement("strong");
  what.textContent = asked.label;
  text.append(navigationText("Агентът предлага да отвори вдясно:") + " ", what);
  if (asked.detail && asked.detail !== asked.label) {
    const where = doc.createElement("small");
    where.textContent = asked.detail;
    text.append(" ", where);
  }
  const yes = doc.createElement("button");
  yes.type = "button";
  yes.className = "v2-propose-yes";
  yes.dataset.v2ProposeAnswer = "yes";
  yes.textContent = navigationText("Отвори");
  const no = doc.createElement("button");
  no.type = "button";
  no.className = "v2-propose-no";
  no.dataset.v2ProposeAnswer = "no";
  no.textContent = navigationText("Не сега");
  bar.append(text, yes, no);
  const answered = new Promise((resolve) => {
    pending = { bar, resolve };
  });
  yes.addEventListener("click", () => {
    finish(true);
    void openPanel(asked.target, context);
  });
  no.addEventListener("click", () => finish(false));
  if (composer) composer.before(bar);
  else doc.getElementById("chat-container")?.append(bar);
  yes.focus({ preventScroll: true });
  return answered;
}

export function setup(context) {
  const media = globalThis.matchMedia?.(DESKTOP);
  placeBar();
  foldHistory();
  showAvatar(context);
  keepLinksBeside();
  media?.addEventListener?.("change", placeBar);
  // The chat (or a future agent tool) asks with this event; it only shows
  // the question, it never opens anything by itself.
  doc.addEventListener("novarium:agent-open", (event) => {
    void propose(event.detail, context);
  });
}
