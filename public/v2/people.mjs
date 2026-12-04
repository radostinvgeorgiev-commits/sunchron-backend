// "Хора" for the v2 shell. Loads messages.js and calls.js only when opened.

let panel = null;

export async function open() {
  if (panel) {
    panel.hidden = false;
    return panel;
  }
  const [{ listThreads }, { getIceServers }] = await Promise.all([
    import("/modules/messages.js"),
    import("/modules/calls.js"),
  ]);

  panel = document.createElement("dialog");
  panel.className = "v2-people-panel";
  panel.setAttribute("aria-label", "Хора");

  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "✕";
  close.setAttribute("aria-label", "Затвори");
  close.addEventListener("click", () => panel.close());

  const title = document.createElement("h2");
  title.textContent = "Хора";

  const body = document.createElement("div");
  body.textContent = "Зареждане…";

  panel.append(close, title, body);
  document.body.append(panel);
  panel.showModal();

  try {
    const threads = await listThreads();
    body.replaceChildren();
    if (!threads.length) {
      body.textContent = "Няма разговори.";
    } else {
      const ul = document.createElement("ul");
      for (const t of threads.slice(0, 10)) {
        const li = document.createElement("li");
        li.textContent = String(t.peer || t.title || "Разговор").slice(0, 80);
        ul.append(li);
      }
      body.append(ul);
    }
  } catch {
    body.textContent = "Неуспешно зареждане.";
  }
  return panel;
}
