/**
 * Чист модул за канали, стрийминг и Live TV.
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function listVideos(fetchImpl = fetch) {
  const res = await fetchImpl("/api/media", { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) throw new Error("videos");
  const data = await res.json();
  return Array.isArray(data.videos) ? data.videos : [];
}

export async function subscribeChannel(channelId, fetchImpl = fetch) {
  if (!channelId) throw new Error("channelId required");
  const res = await fetchImpl(`/api/media/channels/${encodeURIComponent(channelId)}/subscribe`, {
    method: "POST",
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error("subscribe");
  return res.json();
}

export async function loadLiveTvCatalog(fetchImpl = fetch) {
  const res = await fetchImpl("/data/live-tv-catalog.json", { cache: "no-store" });
  if (!res.ok) return [];
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export function renderChannel(channel) {
  return {
    id: channel?.id || "",
    title: escapeHtml(channel?.title || ""),
    description: escapeHtml(channel?.description || ""),
  };
}
