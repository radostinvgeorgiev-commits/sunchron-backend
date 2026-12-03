(() => {
  const title = document.getElementById("statusTitle");
  const meta = document.getElementById("statusMeta");
  const list = document.getElementById("statusList");
  const TITLES = {
    ok: "Всичко работи",
    partial: "Работи, но един от моделите не отговаря",
    down: "Има проблем с услугата",
  };
  const STATUS_TITLES = {
    working: "Работи",
    error: "Не отговаря",
    disabled: "Изключен",
  };
  const row = (name, state) => {
    const resolved = state === "disabled" ? "disabled" : state === "working" ? "working" : "error";
    const item = document.createElement("li");
    item.className = resolved === "disabled" ? "neutral" : resolved === "working" ? "ok" : "bad";
    const label = document.createElement("span");
    label.textContent = name;
    const stateLabel = document.createElement("strong");
    stateLabel.textContent = STATUS_TITLES[resolved];
    item.append(label, stateLabel);
    return item;
  };
  async function refresh() {
    try {
      const response = await fetch("/health/status", { cache: "no-store" });
      if (!response.ok) throw new Error("status");
      const data = await response.json();
      title.textContent = TITLES[data.status] || TITLES.down;
      document.body.dataset.status = data.status;
      meta.textContent = `Проверено в ${new Date(data.checkedAt).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" })}`;
      list.replaceChildren(
        row("Сайтът", data.site ? "working" : "error"),
        ...data.models.map((model) =>
          row(
            model.name,
            typeof model.state === "string"
              ? model.state
              : model.working
                ? "working"
                : "error",
          ),
        ),
      );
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
