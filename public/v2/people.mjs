// "Хора" for the v2 shell: conversations, the wall and channels in one sheet.
// Loaded only when the tab is first pressed; each part loads its own module
// from public/modules/ only when it is shown:
//   Разговори → modules/messages.js (+ modules/calls.js for call readiness)
//   Стена     → modules/feed.js
//   Канали    → modules/channels.js
// Writing, calling and watching stay in the full community window, which every
// row opens.
import {
  createSheet,
  heading,
  note,
  sheetButton,
  sheetRow,
  show,
} from "./sheet.mjs";

const VERSION = "20261205-desktop";
const SECTIONS = [
  { id: "chats", label: "Разговори" },
  { id: "wall", label: "Стена" },
  { id: "channels", label: "Канали" },
];
const loaders = {
  messages: () => import(`/modules/messages.js?v=${VERSION}`),
  calls: () => import(`/modules/calls.js?v=${VERSION}`),
  feed: () => import(`/modules/feed.js?v=${VERSION}`),
  channels: () => import(`/modules/channels.js?v=${VERSION}`),
};
const loaded = new Map();
export function loadModule(name) {
  if (!loaded.has(name)) {
    loaded.set(
      name,
      loaders[name]().catch((error) => {
        loaded.delete(name);
        throw error;
      }),
    );
  }
  return loaded.get(name);
}

let sheet = null;
let current = "chats";
let generation = 0;

function goTo(dialog, context, event) {
  return () => {
    dialog.close();
    context.closeMobileMenu();
    context.dispatch(event);
  };
}

export function directPeopleLinks(dialog, context) {
  return [
    sheetButton(
      "Входящи",
      "fa-inbox",
      () => {
        dialog.close();
        context.closeMobileMenu?.();
        document.getElementById("inboxBtn")?.click();
      },
      { v2Open: "inbox" },
    ),
    sheetButton(
      "Всички разговори и обаждания",
      "fa-comments",
      goTo(dialog, context, "novarium:dm"),
      { v2Open: "dm" },
    ),
    sheetButton(
      "Отвори стената",
      "fa-people-group",
      goTo(dialog, context, "novarium:community"),
      { v2Open: "community" },
    ),
    sheetButton(
      "Отвори каналите",
      "fa-tv",
      goTo(dialog, context, "novarium:media"),
      { v2Open: "media" },
    ),
  ];
}

async function chats(dialog, context, loader) {
  const [threads, ice] = await Promise.allSettled([
    loader("messages").then(({ listThreads }) => listThreads()),
    loader("calls").then(({ getIceServers }) => getIceServers()),
  ]);
  const rows =
    threads.status === "fulfilled" && Array.isArray(threads.value)
      ? threads.value
          .slice(0, 8)
          .map((thread) =>
            sheetRow(
              thread.peerName || "Потребител",
              thread.lastMessage || "",
              "fa-comment",
              goTo(dialog, context, "novarium:dm"),
              { v2Thread: thread.peer || "" },
            ),
          )
      : null;
  const relayed =
    ice.status === "fulfilled" &&
    Array.isArray(ice.value) &&
    ice.value.some((server) =>
      []
        .concat(server?.urls || [])
        .some((url) => /^turns?:/u.test(String(url))),
    );
  return [
    ...(rows === null
      ? [
          note(
            "Прегледът на разговорите не се зареди. Можеш да отвориш пълния раздел.",
          ),
        ]
      : rows.length
        ? rows
        : [note("Все още нямаш разговори.")]),
    note(
      relayed
        ? "Върната е TURN настройка. Реалното обаждане и преводът трябва да се проверят в разговор."
        : "TURN връзката не е потвърдена. Реалното обаждане и преводът трябва да се проверят в разговор.",
      { v2Calls: relayed ? "configured" : "unverified" },
    ),
  ];
}

async function wall(dialog, context, loader) {
  const { listPosts } = await loader("feed");
  const posts = await listPosts();
  const rows = posts
    .slice(0, 6)
    .map((post) =>
      sheetRow(
        post.title || String(post.body || "").slice(0, 80) || "Публикация",
        post.author || post.authorName || "",
        "fa-newspaper",
        goTo(dialog, context, "novarium:community"),
        { v2Post: post.id || "" },
      ),
    );
  return rows.length ? rows : [note("Още няма публикации.")];
}

async function channels(dialog, context, loader) {
  const { listVideos } = await loader("channels");
  const videos = await listVideos();
  const rows = videos
    .slice(0, 6)
    .map((video) =>
      sheetRow(
        video.title || "Видео",
        video.channelName || "",
        "fa-circle-play",
        goTo(dialog, context, "novarium:media"),
        { v2Video: video.id || "" },
      ),
    );
  return rows.length ? rows : [note("Още няма видеа в каналите.")];
}

const RENDER = { chats, wall, channels };

export async function showSection(dialog, context, id, loader = loadModule) {
  current = id;
  const request = ++generation;
  for (const tab of dialog.querySelectorAll("[data-v2-people-tab]")) {
    tab.setAttribute("aria-selected", String(tab.dataset.v2PeopleTab === id));
  }
  const body = dialog.querySelector("[data-v2-people-body]");
  body.dataset.section = id;
  body.replaceChildren(note("Зареждам…"));
  let items;
  try {
    items = await RENDER[id](dialog, context, loader);
  } catch {
    items = [note("Не можах да заредя това сега. Опитай отново след малко.")];
  }
  // Another tab may have been chosen while this one loaded.
  if (current === id && generation === request) body.replaceChildren(...items);
}

function build(context) {
  const dialog = createSheet("Хора");
  const tabs = document.createElement("div");
  tabs.className = "v2-segments";
  tabs.setAttribute("role", "tablist");
  for (const section of SECTIONS) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "v2-segment";
    tab.setAttribute("role", "tab");
    tab.dataset.v2PeopleTab = section.id;
    tab.textContent = section.label;
    tab.addEventListener(
      "click",
      () => void showSection(dialog, context, section.id),
    );
    tabs.append(tab);
  }
  const body = document.createElement("div");
  body.className = "v2-sheet-list";
  body.dataset.v2PeopleBody = "";
  const direct = document.createElement("div");
  direct.className = "v2-sheet-list";
  direct.dataset.v2PeopleDirect = "";
  direct.append(...directPeopleLinks(dialog, context));
  dialog.append(heading("Хора"), direct, tabs, body);
  const shell = document.getElementById("appShell");
  if (shell)
    new MutationObserver(() => {
      if (!shell.hidden) return;
      generation++;
      body.replaceChildren();
      dialog.close();
    }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  return dialog;
}

export function open(context, section = current) {
  if (!sheet) sheet = build(context);
  show(sheet);
  return showSection(sheet, context, section).then(() => sheet);
}
