import { createHash, randomBytes } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

// "Общност" (Community Feed): internal feed where signed-in users share ideas,
// creations, causes, tips, and hobbies, like & comment, and report spam/abuse.
// Zero emails or private data exposed; author can delete own posts; owner moderates.

export const COMMUNITY_COLLECTION = "synchron-community-v1";
const DOC_ID = "feed";

export const COMMUNITY_CATEGORIES = Object.freeze([
  { id: "idea", label: "Идея" },
  { id: "creation", label: "Творение" },
  { id: "cause", label: "Кауза" },
  { id: "tip", label: "Съвет" },
  { id: "hobby", label: "Хоби" },
]);

export const COMMUNITY_LIMITS = Object.freeze({
  posts: 120,
  titleMax: 120,
  bodyMax: 1200,
  commentMax: 400,
  commentsPerPost: 30,
  reportAutoHide: 3,
});

export class CommunityError extends Error {
  constructor(message, status = 400, code = "COMMUNITY_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const clean = (value, max) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").trim().slice(0, max)
    : "";

const authorKeyFor = (ownerId) => {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    throw new CommunityError("Трябва да си влязъл в профила си.", 401, "COMMUNITY_AUTH_REQUIRED");
  }
  return createHash("sha256").update(`community:${ownerId}`).digest("hex").slice(0, 24);
};

const publicAuthorName = (identity) => {
  const raw = clean(identity?.displayName || "", 40);
  if (!raw || raw.includes("@")) return "Потребител";
  return raw.split(/\s+/u)[0] || "Потребител";
};

const validCategory = (value) => {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return COMMUNITY_CATEGORIES.some((c) => c.id === id) ? id : "idea";
};

export function createCommunityFeedService({
  store,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));

  const serialize = (posts, me, isOwner) =>
    posts
      .filter((post) => !post.hidden || isOwner || post.authorKey === me)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((post) => ({
        id: post.id,
        category: post.category || "idea",
        title: post.title || "",
        body: post.body || "",
        attachment: post.attachment || null,
        author: post.author || "Потребител",
        createdAt: post.createdAt,
        likesCount: (post.likes || []).length,
        liked: (post.likes || []).includes(me),
        reportsCount: isOwner ? (post.reports || []).length : undefined,
        reported: (post.reports || []).includes(me),
        hidden: Boolean(post.hidden),
        mine: post.authorKey === me,
        canDelete: post.authorKey === me || isOwner,
        comments: (post.comments || []).map((c) => ({
          id: c.id,
          author: c.author || "Потребител",
          text: c.text,
          createdAt: c.createdAt,
          mine: c.authorKey === me,
        })),
      }));

  async function mutate(identity, fn) {
    const me = authorKeyFor(identity?.memoryOwnerId);
    const isOwner = identity?.role === "owner";
    const row = await db().get(COMMUNITY_COLLECTION, DOC_ID);
    const posts = Array.isArray(row?.data?.posts)
      ? row.data.posts.map((p) => ({
          ...p,
          likes: [...(p.likes || [])],
          reports: [...(p.reports || [])],
          comments: [...(p.comments || [])],
        }))
      : [];
    const next = fn(posts, me, isOwner);
    await db().commitOperations([
      {
        type: "set",
        collection: COMMUNITY_COLLECTION,
        id: DOC_ID,
        data: { posts: next.slice(-COMMUNITY_LIMITS.posts), updatedAt: now() },
      },
    ]);
    return serialize(next, me, isOwner);
  }

  async function list(identity) {
    const me = authorKeyFor(identity?.memoryOwnerId);
    const isOwner = identity?.role === "owner";
    const row = await db().get(COMMUNITY_COLLECTION, DOC_ID);
    const posts = Array.isArray(row?.data?.posts) ? row.data.posts : [];
    return serialize(posts, me, isOwner);
  }

  async function create(identity, { category, title, body, attachment } = {}) {
    const cleanTitle = clean(title, COMMUNITY_LIMITS.titleMax);
    const cleanBody = clean(body, COMMUNITY_LIMITS.bodyMax);
    let safeAttachment = null;
    if (attachment && typeof attachment === "object") {
      const mimeType = String(attachment.mimeType || "").trim().toLowerCase();
      const dataUrl = String(attachment.dataUrl || "").trim();
      const name = String(attachment.name || "file").trim().slice(0, 120);
      if (dataUrl.startsWith(`data:${mimeType};base64,`) && dataUrl.length <= 480_000) {
        safeAttachment = { name, mimeType, dataUrl };
      }
    }
    if (!cleanBody && !safeAttachment) {
      throw new CommunityError("Напиши нещо или прикачи снимка/файл.", 400, "COMMUNITY_BODY_SHORT");
    }
    return mutate(identity, (posts, me) => [
      ...posts,
      {
        id: randomBytes(8).toString("hex"),
        category: validCategory(category),
        title: cleanTitle,
        body: cleanBody,
        attachment: safeAttachment,
        author: publicAuthorName(identity),
        authorKey: me,
        createdAt: now(),
        likes: [],
        reports: [],
        hidden: false,
        comments: [],
      },
    ]);
  }

  async function toggleLike(identity, postId) {
    return mutate(identity, (posts, me) => {
      const post = posts.find((p) => p.id === postId);
      if (!post) throw new CommunityError("Публикацията не е намерена.", 404, "COMMUNITY_NOT_FOUND");
      const idx = post.likes.indexOf(me);
      if (idx >= 0) post.likes.splice(idx, 1);
      else post.likes.push(me);
      return posts;
    });
  }

  async function addComment(identity, postId, text) {
    const cleanText = clean(text, COMMUNITY_LIMITS.commentMax);
    if (cleanText.length < 2) {
      throw new CommunityError("Напиши кратък коментар.", 400, "COMMUNITY_COMMENT_SHORT");
    }
    return mutate(identity, (posts, me) => {
      const post = posts.find((p) => p.id === postId);
      if (!post) throw new CommunityError("Публикацията не е намерена.", 404, "COMMUNITY_NOT_FOUND");
      if (post.comments.length >= COMMUNITY_LIMITS.commentsPerPost) {
        throw new CommunityError("Достигнат е лимитът за коментари под тази публикация.", 400, "COMMUNITY_COMMENTS_FULL");
      }
      post.comments.push({
        id: randomBytes(6).toString("hex"),
        author: publicAuthorName(identity),
        authorKey: me,
        text: cleanText,
        createdAt: now(),
      });
      return posts;
    });
  }

  async function report(identity, postId) {
    return mutate(identity, (posts, me) => {
      const post = posts.find((p) => p.id === postId);
      if (!post) throw new CommunityError("Публикацията не е намерена.", 404, "COMMUNITY_NOT_FOUND");
      if (!post.reports.includes(me)) post.reports.push(me);
      if (post.reports.length >= COMMUNITY_LIMITS.reportAutoHide) {
        post.hidden = true;
      }
      return posts;
    });
  }

  async function remove(identity, postId) {
    return mutate(identity, (posts, me, isOwner) => {
      const post = posts.find((p) => p.id === postId);
      if (!post) throw new CommunityError("Публикацията не е намерена.", 404, "COMMUNITY_NOT_FOUND");
      if (post.authorKey !== me && !isOwner) {
        throw new CommunityError("Можеш да изтриеш само своя публикация.", 403, "COMMUNITY_FORBIDDEN");
      }
      return posts.filter((p) => p.id !== postId);
    });
  }

  return { list, create, toggleLike, addComment, report, remove };
}

let defaultService;
export function getCommunityFeedService() {
  return (defaultService ||= createCommunityFeedService());
}
