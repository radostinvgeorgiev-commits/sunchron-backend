(() => {
  const title = document.getElementById("statusTitle");
  const meta = document.getElementById("statusMeta");
  const list = document.getElementById("statusList");

  const COMPONENTS = [
    { id: "avatar", label: "Личен аватар" },
    { id: "memory", label: "5-слойна памет" },
    { id: "reminders", label: "Напомняния" },
    { id: "tasks", label: "Задачи" },
    { id: "video", label: "Видеоразговори" },
    { id: "tv", label: "ТВ и Радио" },
    { id: "skills", label: "Каталог умения" },
    { id: "google", label: "Google / GitHub" },
  ];

  const TITLES = {
    ok: "Всичко работи",
    partial: "Работи с ограничения",
    down: "Има проблем с услугата",
  };

  const row = (name, state) => {
    const item = document.createElement("li");
    item.className = state === "working" ? "ok" : state === "disabled" ? "neutral" : state === "unknown" ? "neutral" : "bad";
    const label = document.createElement("span");
    label.textContent = name;
    const stateLabel = document.createElement("strong");
    stateLabel.textContent =
      state === "working" ? "Работи" :
      state === "disabled" ? "Не е конфигурирано" :
      state === "unknown" ? "Не е проверено" :
      "Не отговаря";
    item.append(label, stateLabel);
    return item;
  };

  async function refresh() {
    try {
      const response = await fetch("/health/status?cached=1", { cache: "no-store" });
      if (!response.ok) throw new Error("status");
      const data = await response.json();
      title.textContent = TITLES[data.status] || TITLES.down;
      document.body.dataset.status = data.status;
      meta.textContent = "Сайтът е проверен; статусът на моделите е от последна проверка или конфигурация. Не е изпратена AI заявка.";

      const items = COMPONENTS.map((c) => {
        const live = data.components?.[c.id];
        let state = "unknown";
        if (live) {
          if (live.enabled === false) state = "disabled";
          else if (live.working === false) state = "error";
          else if (live.working === true || live.enabled === true) state = "working";
        }
        return row(c.label, state);
      });
      const models = (Array.isArray(data.models) ? data.models : []).map(model => row(model.name, model.state || (model.working === true ? "working" : "unknown")));
      list.replaceChildren(...items, ...models);
    } catch {
      title.textContent = TITLES.down;
      document.body.dataset.status = "down";
      meta.textContent = "Сайтът не отговори на проверката.";
      list.replaceChildren(row("Сайтът", "error"));
    }
  }

  refresh();
  setInterval(refresh, 60_000);
})();
