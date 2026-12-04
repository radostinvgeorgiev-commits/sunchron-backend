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

function goTo(dialog, context, event) {
  return () => {
    dialog.close();
    context.closeMobileMenu();
    context.dispatch(event);
  };
}

async function chats(dialog, context) {
  const [{ listThreads }, { getIceServers }] = await Promise.all([
    loadModule("messages"),
    loadModule("calls"),
  ]);
  const [threads, iceServers] = await Promise.all([
    listThreads(),
    getIceServers(),
  ]);
  const relayed = iceServers.some((server) =>
    [].concat(server?.urls || []).some((url) => /^turns?:/u.test(String(url))),
  );
  const rows = threads
    .slice(0, 8)
    .map((thread) =>
      sheetRow(
        thread.peerName || "Потребител",
        thread.lastMessage || "",
        "fa-comment",
        goTo(dialog, context, "novarium:dm"),
        { v2Thread: thread.peer || "" },
      ),
    );
  return [
    ...(rows.length ? rows : [note("Все още нямаш разговори.")]),
    note(
      relayed
        ? "Гласови и видеообаждания с превод: готови и през мобилни мрежи."
        : "Обажданията работят, но през някои мобилни мрежи може да не се свържат.",
      { v2Calls: relayed ? "relay" : "direct" },
    ),
    sheetButton(
      "Всички разговори и обаждания",
      "fa-comments",
      goTo(dialog, context, "novarium:dm"),
      {
        v2Open: "dm",
      },
    ),
  ];
}

async function wall(dialog, context) {
  const { listPosts } = await loadModule("feed");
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
  return [
    ...(rows.length ? rows : [note("Още няма публикации.")]),
    sheetButton(
      "Отвори стената",
      "fa-people-group",
      goTo(dialog, context, "novarium:community"),
      {
        v2Open: "community",
      },
    ),
  ];
}

async function channels(dialog, context) {
  const { listVideos } = await loadModule("channels");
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
  return [
    ...(rows.length ? rows : [note("Още няма видеа в каналите.")]),
    sheetButton(
      "Отвори каналите",
      "fa-tv",
      goTo(dialog, context, "novarium:media"),
      { v2Open: "media" },
    ),
  ];
}

const RENDER = { chats, wall, channels };

async function showSection(dialog, context, id) {
  current = id;
  for (const tab of dialog.querySelectorAll("[data-v2-people-tab]")) {
    tab.setAttribute("aria-selected", String(tab.dataset.v2PeopleTab === id));
  }
  const body = dialog.querySelector("[data-v2-people-body]");
  body.dataset.section = id;
  body.replaceChildren(note("Зареждам…"));
  let items;
  try {
    items = await RENDER[id](dialog, context);
  } catch {
    items = [note("Не можах да заредя това сега. Опитай отново след малко.")];
  }
  // Another tab may have been chosen while this one loaded.
  if (current === id) body.replaceChildren(...items);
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
  dialog.append(heading("Хора"), tabs, body);
  return dialog;
}

export function open(context, section = current) {
  if (!sheet) sheet = build(context);
  show(sheet);
  return showSection(sheet, context, section).then(() => sheet);
}
