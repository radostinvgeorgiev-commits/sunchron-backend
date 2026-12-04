// Profile-menu switcher for the four looks (T. 30) and the large-text mode
// for older people (T. 31). The look itself lives in themes-and-senior-mode.js;
// this file only connects its buttons and keeps their pressed state honest.
(() => {
  const theme = globalThis.NovariumTheme;
  const root = globalThis.document?.getElementById("themeSwitcher");
  if (!theme || !root) return;

  const themeButtons = [...root.querySelectorAll("[data-theme-choice]")];
  const seniorButton = root.querySelector("#seniorModeBtn");

  function sync() {
    const current = theme.getTheme();
    for (const button of themeButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.themeChoice === current),
      );
    }
    seniorButton?.setAttribute("aria-pressed", String(theme.isSeniorMode()));
  }

  for (const button of themeButtons) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      theme.setTheme(button.dataset.themeChoice);
    });
  }
  seniorButton?.addEventListener("click", (event) => {
    event.stopPropagation();
    theme.toggleSeniorMode();
  });

  globalThis.document.addEventListener("novarium:theme-change", sync);
  sync();
})();
