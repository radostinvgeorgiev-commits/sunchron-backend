// "Още" for the v2 shell. Includes feed and channels as lazy entries.

const SECTIONS = [
  { label: "Стена", icon: "fa-newspaper", module: "feed" },
  { label: "Канали", icon: "fa-tv", module: "channels" },
  { label: "Пазар", icon: "fa-store", event: "novarium:market" },
  { label: "Каузи", icon: "fa-hand-holding-heart", event: "novarium:causes" },
];

let sheet = null;

function button(label, icon, onClick) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "v2-sheet-item";
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${icon}`;
  glyph.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.textContent = label;
  item.append(glyph, text);
  item.addEventListener("click", onClick);
  return item;
}

async function openModule(name) {
  if (name === "feed") {
    const mod = await import("/modules/feed.js");
    const posts = await mod.listPosts().catch(() => []);
    alert(posts.length ? `${posts.length} поста` : "Няма постове.");
  } else if (name === "channels") {
    const mod = await import("/modules/channels.js");
    const videos = await mod.listVideos().catch(() => []);
    alert(videos.length ? `${videos.length} видеа` : "Няма видеа.");
  }
}

export function open(context) {
  if (!sheet) {
    sheet = document.createElement("dialog");
    sheet.className = "v2-sheet";
    sheet.setAttribute("aria-label", "Още");
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.setAttribute("aria-label", "Затвори");
    close.addEventListener("click", () => sheet.close());
    const list = document.createElement("div");
    for (const s of SECTIONS) {
      list.append(
        button(s.label, s.icon, async () => {
          sheet.close();
          if (s.module) await openModule(s.module);
          else if (s.event) context.dispatch(s.event);
        }),
      );
    }
    list.append(
      button("Класически изглед", "fa-rotate-left", () => context.setClassic()),
    );
    sheet.append(close, list);
    document.body.append(sheet);
  }
  if (!sheet.open) sheet.showModal();
  return sheet;
}
