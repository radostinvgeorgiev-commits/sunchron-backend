// Registers the minimal service worker that makes NovariumAI installable
// ("Add to Home Screen"). Failures are silent: the site works without it.
if ("serviceWorker" in navigator) {
  addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

// A phone keeps an opened page (and an app on the home screen) in memory for
// days without loading it again, so a person kept seeing an old version after
// an update. When the page comes back to the screen, or every 30 minutes, it
// asks which version is live and reloads itself if it is newer, but never
// while the person is typing or an answer is coming, and never while the chat
// shows a picture or clip made on this page or has some waiting: those live
// only on this page, and a reload would lose them (review r5).
(() => {
  let loadedCommit = "";
  let lastCheck = 0;
  const readCommit = () =>
    fetch("/health", { cache: "no-store", credentials: "omit" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => (typeof data?.commit === "string" ? data.commit : ""))
      .catch(() => "");
  const idle = () => {
    const input = document.getElementById("chatInput");
    const send = document.getElementById("sendBtn");
    if (input && input.value.trim()) return false;
    if (send && send.classList.contains("is-stop")) return false;
    if (
      document.querySelector(
        '#chatMessages .generated-image, #chatMessages .generated-video, #chatMessages .media-proposals button[data-media-state="queued"], #chatMessages .media-proposals button[data-media-state="running"]',
      )
    ) {
      return false;
    }
    if (document.activeElement?.matches?.("input, textarea, [contenteditable]")) {
      const value = document.activeElement.value ?? document.activeElement.textContent;
      if (String(value || "").trim()) return false;
    }
    return true;
  };
  const check = async () => {
    if (document.visibilityState !== "visible" || Date.now() - lastCheck < 60_000) return;
    lastCheck = Date.now();
    const live = await readCommit();
    if (!live || live === "unknown") return;
    if (!loadedCommit) {
      loadedCommit = live;
      return;
    }
    if (live !== loadedCommit && idle()) location.reload();
  };
  readCommit().then((commit) => {
    loadedCommit = commit;
    lastCheck = Date.now();
  });
  document.addEventListener("visibilitychange", check);
  addEventListener("pageshow", (event) => {
    if (event.persisted) check();
  });
  setInterval(check, 30 * 60_000);
})();

// 1-click "Инсталирай приложението" (PWA) helper in the top-right profile menu.
(() => {
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  let deferredPrompt = null;

  const isStandalone = () =>
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    window.navigator?.standalone === true;

  const isIos = () => /iphone|ipad|ipod/iu.test(navigator.userAgent || "");

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
  });

  async function install() {
    if (isStandalone()) {
      window.alert(text("NovariumAI вече е инсталирано като приложение."));
      return "installed";
    }
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice.catch(() => ({ outcome: "dismissed" }));
      deferredPrompt = null;
      return choice?.outcome || "dismissed";
    }
    if (isIos()) {
      window.alert(
        text("На iPhone: натисни бутона „Сподели“ в Safari и избери „Добави на началния екран“."),
      );
      return "ios-instructions";
    }
    window.alert(
      text("Отвори менюто на браузъра (⋮) и избери „Инсталирай NovariumAI“ или „Добави на началния екран“."),
    );
    return "manual-instructions";
  }

  globalThis.NovariumPWA = Object.freeze({
    isStandalone,
    canInstall: () => Boolean(deferredPrompt),
    install,
  });

  const mountButton = () => {
    if (isStandalone()) return;
    const body = document.querySelector("#rightRail .nv-rail-body");
    if (!body || body.querySelector("#installPwaBtn")) return;
    const btn = document.createElement("button");
    btn.id = "installPwaBtn";
    btn.type = "button";
    btn.className = "nv-rail-item";
    btn.innerHTML = `<i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i><span>${text("Инсталирай приложението")}</span>`;
    btn.addEventListener("click", () => {
      void install();
    });
    const logoutBtn = body.querySelector("#logoutBtn, [data-rail-for='logoutBtn']");
    if (logoutBtn) body.insertBefore(btn, logoutBtn);
    else body.appendChild(btn);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountButton);
  } else {
    mountButton();
  }
})();
