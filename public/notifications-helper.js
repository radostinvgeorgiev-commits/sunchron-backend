(() => {
  // Opt-in browser notifications helper for avatar reminders, daily plans, and tasks.
  // Never prompts automatically on page load — only when the person explicitly asks.
  const supported = () => typeof window !== "undefined" && "Notification" in window;
  const permission = () => (supported() ? Notification.permission : "unsupported");

  async function request() {
    if (!supported()) return "unsupported";
    if (Notification.permission === "granted") return "granted";
    try {
      return await Notification.requestPermission();
    } catch {
      return "denied";
    }
  }

  function notify(title, body = "") {
    if (!supported() || Notification.permission !== "granted") return false;
    try {
      new Notification(String(title || "NovariumAI"), {
        body: String(body || ""),
        icon: "/novariumai-mark.png",
      });
      return true;
    } catch {
      return false;
    }
  }

  globalThis.NovariumNotifications = Object.freeze({
    supported,
    permission,
    request,
    notify,
  });
})();
