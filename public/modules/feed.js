/**
 * Чист модул за социална стена.
 * Постове, лайкове, коментари, докладване.
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function listPosts(fetchImpl = fetch) {
  const res = await fetchImpl("/api/community", { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) throw new Error("feed");
  const data = await res.json();
  return Array.isArray(data.posts) ? data.posts : [];
}

export async function createPost({ title, body, category }, fetchImpl = fetch) {
  const res = await fetchImpl("/api/community", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ title, body, category }),
  });
  if (!res.ok) throw new Error("create");
  return res.json();
}

export async function toggleLike(postId, fetchImpl = fetch) {
  if (!postId) throw new Error("postId required");
  const res = await fetchImpl(`/api/community/${encodeURIComponent(postId)}/like`, {
    method: "POST",
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error("like");
  return res.json();
}

export async function reportPost(postId, fetchImpl = fetch) {
  if (!postId) throw new Error("postId required");
  const res = await fetchImpl(`/api/community/${encodeURIComponent(postId)}/report`, {
    method: "POST",
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error("report");
  return res.json();
}

export function renderPost(post) {
  return {
    id: post?.id || "",
    title: escapeHtml(post?.title || ""),
    body: escapeHtml(post?.body || ""),
    // The wall's API calls the author "author"; "authorName" is kept for
    // older callers.
    author: escapeHtml(post?.author || post?.authorName || ""),
  };
}
