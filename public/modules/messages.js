/**
 * Чист модул за лични съобщения с автоматичен превод.
 * Готов за lazy-loading. Не зависи от community.js.
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function listThreads(fetchImpl = fetch) {
  const res = await fetchImpl("/api/dm", { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) throw new Error("threads");
  const data = await res.json();
  return Array.isArray(data.threads) ? data.threads : [];
}

export async function listMessages(peer, fetchImpl = fetch) {
  if (!peer) throw new Error("peer required");
  const res = await fetchImpl(`/api/dm/${encodeURIComponent(peer)}`, {
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error("messages");
  const data = await res.json();
  return Array.isArray(data.messages) ? data.messages : [];
}

export async function translateMessage(text, targetLang = "bg", fetchImpl = fetch) {
  const body = JSON.stringify({ text: String(text || "").slice(0, 1000), targetLang });
  const res = await fetchImpl("/api/dm/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body,
  });
  if (!res.ok) return { translated: text, sameLanguage: true, unavailable: true };
  const data = await res.json().catch(() => ({}));
  return {
    translated: data.translated || text,
    sameLanguage: Boolean(data.sameLanguage),
    unavailable: Boolean(data.unavailable),
  };
}

export function renderMessage(message, translation) {
  const original = escapeHtml(message?.body || "");
  const translated = translation && !translation.sameLanguage
    ? escapeHtml(translation.translated)
    : "";
  return {
    html: translated
      ? `<div class="msg"><p class="original">${original}</p><p class="translated">${translated}</p></div>`
      : `<div class="msg"><p class="original">${original}</p></div>`,
    hasTranslation: Boolean(translated),
  };
}
