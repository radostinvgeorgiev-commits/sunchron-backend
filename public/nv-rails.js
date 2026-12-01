// Fold the left sidebar to icons without adding another profile menu.
(() => {
  const shell = document.getElementById("appShell");
  if (!shell) return;
  const leftButton = document.getElementById("sidebarRailBtn");
  const say = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  const remember = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private window: the choice lasts until the page closes.
    }
  };
  const recall = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };

  // Every button in the folded left menu shows its name on hover.
  const nameButtons = () => {
    for (const item of document.querySelectorAll("#sidebar button, #sidebar a, #sidebar summary")) {
      if (item.title) continue;
      const name = item.textContent.replace(/\s+/gu, " ").trim();
      if (name) item.title = name;
    }
  };

  const setLeft = (folded) => {
    shell.classList.toggle("nv-left-folded", folded);
    if (leftButton) {
      leftButton.setAttribute("aria-expanded", String(!folded));
      const label = say(folded ? "Отвори менюто" : "Свий менюто");
      leftButton.setAttribute("aria-label", label);
      leftButton.title = label;
    }
    if (folded) nameButtons();
    remember("nv-left-folded", folded ? "1" : "0");
  };
  leftButton?.addEventListener("click", () => setLeft(!shell.classList.contains("nv-left-folded")));

  document.querySelector("#sidebarMore > summary")?.addEventListener("click", () => {
    if (shell.classList.contains("nv-left-folded")) setLeft(false);
  });
  setLeft(recall("nv-left-folded") === "1");
})();
