// Three small per-person tools on top of pure services:
// - /api/search: one search over the person's own memories, chats, knowledge
//   files and tasks (universalSearchService.js);
// - /api/undo: the person's recent recorded actions and marking one undone
//   (actionUndoService.js). The list lives in the server's memory, so it is
//   per server instance and empty after a restart; undoing marks the entry and
//   returns its earlier state, it does not change any stored data;
// - /api/trust-center: how much the person has stored, without secrets, and
//   where to download or delete it (trustCenterService.js). The copy and the
//   deletion stay in /api/account.
// Every route sits behind requireOwnerSession: the identity comes from the
// session, never from the request, and every read is scoped to
// req.owner.memoryOwnerId.
import express from "express";
import { searchUserWorkspace } from "../services/universalSearchService.js";
import {
  listRecentActions,
  undoLastAction,
} from "../services/actionUndoService.js";
import { buildDataOverview } from "../services/trustCenterService.js";
import {
  listConversationSummaries,
  listProfileMemories,
} from "../services/memoryService.js";
import { exportTasks } from "../services/taskManagementService.js";
import { getKnowledgeFilesService } from "../services/knowledgeFilesService.js";
import { logSafeError } from "../utils/safeLogging.js";

const MAX_QUERY_LENGTH = 200;

const list = (value) => (Array.isArray(value) ? value : []);

// A part that cannot be read leaves that part empty and is named, so one
// unavailable store does not hide the rest.
async function readPart(name, read, missing) {
  try {
    return list(await read());
  } catch (error) {
    logSafeError(`[Trust tools] ${name}`, error);
    missing.push(name);
    return [];
  }
}

export async function readOwnSources(ownerId, readers = {}) {
  const {
    listMemories = (id) => listProfileMemories({ ownerId: id }),
    listConversations = (id) => listConversationSummaries(undefined, id),
    listFiles = (id) => getKnowledgeFilesService().list(id),
    listTasks = (id) => exportTasks(id),
  } = readers;
  const missing = [];
  const [memories, conversations, files, tasks] = await Promise.all([
    readPart("memories", () => listMemories(ownerId), missing),
    readPart("conversations", () => listConversations(ownerId), missing),
    readPart("files", () => listFiles(ownerId), missing),
    readPart("tasks", () => listTasks(ownerId), missing),
  ]);
  // Every reader above is already limited to this person; ownerId is set on
  // each item so the services' own owner check holds as well.
  const own = (items, pick) =>
    items.filter(Boolean).map((item) => ({ ...pick(item), ownerId }));
  return {
    missing,
    sources: {
      memories: own(memories, (m) => ({
        id: m.id,
        fact: m.fact,
        updatedAt: m.updateTime || m.updatedAt || m.createdAt || null,
      })),
      conversations: own(conversations, (c) => ({
        id: c.sessionId || c.id,
        title: c.title,
        updatedAt: c.updatedAt || null,
      })),
      files: own(files, (f) => ({
        id: f.id,
        name: f.name,
        updatedAt: f.addedAt || null,
      })),
      tasks: own(tasks, (t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        updatedAt: t.updatedAt || t.createdAt || null,
      })),
    },
  };
}

function requireIdentity(req, res) {
  const ownerId = req.owner?.memoryOwnerId;
  if (typeof ownerId === "string" && ownerId) return ownerId;
  res
    .status(401)
    .json({ error: "Нужен е вход в профила.", code: "AUTH_REQUIRED" });
  return null;
}

function noStore(_req, res, next) {
  res.setHeader("Cache-Control", "no-store");
  next();
}

export function createSearchRouter({ readers } = {}) {
  const router = express.Router();
  router.use(noStore);
  router.get("/", async (req, res) => {
    const ownerId = requireIdentity(req, res);
    if (!ownerId) return undefined;
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (!query) {
      return res
        .status(400)
        .json({ error: "Напиши какво търсиш.", code: "SEARCH_QUERY_REQUIRED" });
    }
    if (query.length > MAX_QUERY_LENGTH) {
      return res
        .status(400)
        .json({
          error: "Търсенето е твърде дълго.",
          code: "SEARCH_QUERY_TOO_LONG",
        });
    }
    const { sources, missing } = await readOwnSources(ownerId, readers);
    const results = searchUserWorkspace({
      ownerId,
      query,
      sources,
      limit: Number(req.query.limit) || 20,
    });
    return res.json({ query, results, missing });
  });
  return router;
}

export function createUndoRouter({
  listActions = listRecentActions,
  undoAction = undoLastAction,
} = {}) {
  const router = express.Router();
  router.use(noStore);
  router.get("/", (req, res) => {
    const ownerId = requireIdentity(req, res);
    if (!ownerId) return undefined;
    const actions = listActions(ownerId, Number(req.query.limit) || 20).map(
      ({ id, actionType, label, createdAt, undoneAt }) => ({
        id,
        actionType,
        label,
        createdAt,
        undoneAt,
      }),
    );
    return res.json({ actions });
  });
  router.post("/:actionId", (req, res) => {
    const ownerId = requireIdentity(req, res);
    if (!ownerId) return undefined;
    try {
      const beforeState = undoAction(ownerId, req.params.actionId);
      // Only the entry is marked: putting the earlier state back belongs to
      // the tool that made the change.
      return res.json({ undone: true, applied: false, beforeState });
    } catch (error) {
      const message = String(error?.message || "");
      if (message === "Action not found") {
        return res
          .status(404)
          .json({ error: "Няма такова действие.", code: "UNDO_NOT_FOUND" });
      }
      if (message === "Action already undone") {
        return res
          .status(409)
          .json({
            error: "Действието вече е отменено.",
            code: "UNDO_ALREADY_DONE",
          });
      }
      logSafeError("[Undo]", error);
      return res
        .status(400)
        .json({
          error: "Действието не може да се отмени.",
          code: "UNDO_FAILED",
        });
    }
  });
  return router;
}

export function createTrustCenterRouter({ readers } = {}) {
  const router = express.Router();
  router.use(noStore);
  router.get("/", async (req, res) => {
    const ownerId = requireIdentity(req, res);
    if (!ownerId) return undefined;
    const { sources, missing } = await readOwnSources(ownerId, readers);
    const overview = buildDataOverview({
      ownerId,
      memories: sources.memories,
      conversations: sources.conversations,
      tasks: sources.tasks,
    });
    return res.json({
      generatedAt: overview.generatedAt,
      counts: { ...overview.counts, files: sources.files.length },
      missing,
      // The owner's own profile is not copied or deleted from the site.
      actions:
        req.owner.role === "owner"
          ? {}
          : { export: "/api/account/export", delete: "/api/account/delete" },
    });
  });
  return router;
}
