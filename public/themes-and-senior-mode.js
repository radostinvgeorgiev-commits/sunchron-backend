(() => {
  const THEME_STORAGE_KEY = "novariumTheme";
  const SENIOR_STORAGE_KEY = "novariumSeniorMode";
  const THEMES = Object.freeze([
    Object.freeze({ id: "cosmos", label: "Нощен Космос" }),
    Object.freeze({ id: "day", label: "Светъл Ден" }),
    Object.freeze({ id: "gold", label: "Златен Премиум" }),
    Object.freeze({ id: "minimal", label: "Спокоен Минимал" }),
  ]);
  const VALID_THEME_IDS = new Set(THEMES.map((item) => item.id));

  let currentTheme = "cosmos";
  let seniorMode = false;

  function safeReadStorage(key) {
    try {
      return globalThis.localStorage?.getItem?.(key) ?? null;
    } catch {
      return null;
    }
  }

  function safeWriteStorage(key, value) {
    try {
      globalThis.localStorage?.setItem?.(key, value);
    } catch {
      // Storage may be unavailable in private/sandboxed contexts.
    }
  }

  function normalizeTheme(themeId) {
    const clean = typeof themeId === "string" ? themeId.trim().toLowerCase() : "";
    return VALID_THEME_IDS.has(clean) ? clean : "cosmos";
  }

  function applyToDom() {
    const root = globalThis.document?.documentElement;
    if (!root) return;
    root.dataset.theme = currentTheme;
    if (seniorMode) {
      root.dataset.seniorMode = "true";
    } else {
      delete root.dataset.seniorMode;
    }
  }

  function emitChange() {
    if (
      typeof globalThis.document?.dispatchEvent === "function" &&
      typeof globalThis.CustomEvent === "function"
    ) {
      globalThis.document.dispatchEvent(
        new globalThis.CustomEvent("novarium:theme-change", {
          detail: { theme: currentTheme, seniorMode },
        }),
      );
    }
  }

  function listThemes() {
    return THEMES;
  }

  function getTheme() {
    return currentTheme;
  }

  function setTheme(themeId, { persist = true } = {}) {
    currentTheme = normalizeTheme(themeId);
    if (persist) safeWriteStorage(THEME_STORAGE_KEY, currentTheme);
    applyToDom();
    emitChange();
    return currentTheme;
  }

  function isSeniorMode() {
    return seniorMode;
  }

  function setSeniorMode(enabled, { persist = true } = {}) {
    seniorMode = Boolean(enabled);
    if (persist) safeWriteStorage(SENIOR_STORAGE_KEY, seniorMode ? "true" : "false");
    applyToDom();
    emitChange();
    return seniorMode;
  }

  function toggleSeniorMode() {
    return setSeniorMode(!seniorMode);
  }

  // Initialize from saved user preference (defaults to cosmos + seniorMode=false).
  currentTheme = normalizeTheme(safeReadStorage(THEME_STORAGE_KEY));
  seniorMode = safeReadStorage(SENIOR_STORAGE_KEY) === "true";
  applyToDom();

  globalThis.NovariumTheme = Object.freeze({
    listThemes,
    getTheme,
    setTheme,
    isSeniorMode,
    setSeniorMode,
    toggleSeniorMode,
  });
})();
