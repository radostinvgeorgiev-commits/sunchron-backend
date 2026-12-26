import { createHash } from "node:crypto";

import { DEFAULT_CLAUDE_CHAT_MODEL } from "./novariumService.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { logSafeError } from "../utils/safeLogging.js";
import { claudeAuthHeaders, hasClaudeAccess } from "./claudeAuth.js";

// "Работа с Claude": a person hands a bigger task to Claude, which works in
// Anthropic's closed container with its ready skills (presentation, Word,
// Excel, PDF), may search the web, and gives back text and finished files.
//
// - The container is Anthropic's, not ours: no access to our servers, keys or
//   the person's data. Only what the person typed goes in.
// - Files stay in Anthropic's file store. We keep a short list of which file
//   belongs to whom, so a person can download only their own files.
// - Members pay units for each task (reserved by the router); the owner not.
export const CLAUDE_WORK_COLLECTION = "synchron-claude-work-v1";
export const CLAUDE_WORK_LIMITS = Object.freeze({
  task: 8000,
  instructions: 20000,
  files: 30,
  continuations: 5,
  timeoutMs: 240_000,
  maxTokens: 16000,
  webSearches: 5,
  answer: 30000,
  fileBytes: 30 * 1024 * 1024,
});
// Anthropic's ready skills that run inside the container.
export const CLAUDE_WORK_SKILLS = Object.freeze({
  pptx: "Презентация (PowerPoint)",
  docx: "Документ (Word)",
  xlsx: "Таблица (Excel)",
  pdf: "PDF",
});
const API = "https://api.anthropic.com/v1";
const DELETE_TIMEOUT_MS = 20_000;
// File ids at Anthropic whose delete was not confirmed when their owner
// deleted the account. Only the ids are kept, with nothing about whose they
// were (the person's own list goes with the account); the site's cleanup
// tries them again (periodicCleanupService.js). The cap only guards the
// document size: 30 files a person, so it is never near.
const PENDING_DELETES_ID = "pending-file-deletes";
const MAX_PENDING_DELETES = 10_000;
const PENDING_RETRY_LIMIT = 20;
const WRITE_ATTEMPTS = 3;
const WRITE_CLASHES = new Set(["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"]);
const isWriteClash = (error) => WRITE_CLASHES.has(String(error?.upstreamErrorStatus || ""));
const SYSTEM = [
  "Ти си Claude и работиш за човек в NovariumAI (novariumai.com) като помощник за по-големи задачи.",
  "Отговаряй на езика, на който е написана задачата. Пиши ясно и кратко, без технически жаргон.",
  "Когато правиш файл (презентация, документ, таблица, PDF, картинка, CSV), запиши готовия файл в папката $OUTPUT_DIR, за да може човекът да го изтегли. Давай на файла кратко ясно име.",
  "Не твърди, че си публикувал, изпратил или платил нещо: ти само подготвяш. Накрая кажи в едно изречение какво е готово и кои файлове има.",
].join("\n");

export class ClaudeWorkError extends Error {
  constructor(message, status = 400, code = "CLAUDE_WORK_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const clean = (value, max) =>
  typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").trim().slice(0, max) : "";

function ownerKey(ownerId) {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    throw new ClaudeWorkError("Липсва профил.", 401, "CLAUDE_WORK_OWNER_REQUIRED");
  }
  return createHash("sha256").update(`claude-work:${ownerId}`).digest("hex").slice(0, 48);
}

// Every file the container returned, wherever it sits in the answer.
export function collectFileIds(content) {
  const found = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return undefined;
    if (typeof value.file_id === "string" && value.file_id) found.add(value.file_id);
    return Object.values(value).forEach(walk);
  };
  walk(content);
  return [...found];
}

export function answerText(content) {
  return (Array.isArray(content) ? content : [])
    .filter((block) => block?.type === "text")
    .map((block) => block.text || "")
    .join("")
    .trim();
}

// A person's own skills (add-ons of kind "skill") become plain instructions.
export function skillInstructions(skills = []) {
  return skills
    .map((skill) => `## ${clean(skill.name, 60)}\n${clean(skill.instructions, 8000)}`)
    .join("\n\n")
    .slice(0, CLAUDE_WORK_LIMITS.instructions);
}

export function buildClaudeWorkRequest({
  model,
  task,
  skills = [],
  webSearch = false,
  instructions = "",
  connectors = [],
  containerId = "",
}) {
  const chosen = skills.filter((id) => Object.hasOwn(CLAUDE_WORK_SKILLS, id));
  const tools = [{ type: "code_execution_20260521", name: "code_execution" }];
  if (webSearch) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: CLAUDE_WORK_LIMITS.webSearches });
  // Connectors (MCP): Anthropic connects to them from its own servers.
  const mcpServers = connectors.slice(0, 3).map((connector, index) => ({ type: "url", url: connector.url, name: `connector-${index + 1}` }));
  for (const server of mcpServers) tools.push({ type: "mcp_toolset", mcp_server_name: server.name });
  const container = {
    ...(containerId ? { id: containerId } : {}),
    ...(chosen.length ? { skills: chosen.map((id) => ({ type: "anthropic", skill_id: id, version: "latest" })) } : {}),
  };
  return {
    model,
    max_tokens: CLAUDE_WORK_LIMITS.maxTokens,
    system: instructions ? `${SYSTEM}\n\nДопълнителни умения, които човекът е избрал:\n${instructions}` : SYSTEM,
    tools,
    ...(mcpServers.length ? { mcp_servers: mcpServers } : {}),
    ...(Object.keys(container).length ? { container } : {}),
  };
}

export const claudeWorkBetas = (body) =>
  ["code-execution-2025-08-25", ...(body.mcp_servers ? ["mcp-client-2025-11-20"] : [])].join(",");

async function describeError(response) {
  try {
    const body = await response.json();
    return `${String(body?.error?.type || "").slice(0, 60)}: ${String(body?.error?.message || "")
      .replace(/sk-ant-[A-Za-z0-9_-]+/gu, "[key]")
      .slice(0, 300)}`;
  } catch {
    return "";
  }
}

export function createClaudeWorkService({ store, env = process.env, fetchImpl = fetch, now = () => Date.now() } = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));
  const apiKey = () => env.ANTHROPIC_API_KEY;
  const model = () => env.CLAUDE_WORK_MODEL || env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_CHAT_MODEL;
  const connected = () => hasClaudeAccess(env);
  const headers = async (extra = {}) => ({
    ...(await claudeAuthHeaders({ apiKey: apiKey(), env, fetchImpl })),
    "anthropic-version": "2023-06-01",
    ...extra,
  });

  async function readFiles(ownerId) {
    const row = await db().get(CLAUDE_WORK_COLLECTION, ownerKey(ownerId));
    return Array.isArray(row?.data?.files) ? row.data.files : [];
  }

  // Deletes one file at Anthropic. Null when the file is gone (deleted now,
  // or already: 404); otherwise what went wrong, for the log: a status or an
  // error's kind, never a file id or a key.
  async function deleteAtAnthropic(id) {
    if (!connected()) return { code: "CLAUDE_WORK_NO_KEY" };
    try {
      const response = await fetchImpl(`${API}/files/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: await headers(),
        signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
      });
      return response.ok || response.status === 404 ? null : { status: response.status };
    } catch (error) {
      return error;
    }
  }

  // Deletes the given files at Anthropic, in order. After the first delete
  // that is not confirmed the rest are not tried (Anthropic or the key is
  // not working now, and each try can wait 20 seconds); they wait with it.
  async function deleteAllAtAnthropic(ids) {
    const done = [];
    const failed = [];
    let failure = null;
    for (const id of ids) {
      if (failure) {
        failed.push(id);
        continue;
      }
      failure = await deleteAtAnthropic(id);
      (failure ? failed : done).push(id);
    }
    return { done, failed, failure };
  }

  async function readPending() {
    const row = await db().get(CLAUDE_WORK_COLLECTION, PENDING_DELETES_ID, { includeMetadata: true });
    if (!row) return null;
    const ids = Array.isArray(row.data?.fileIds)
      ? row.data.fileIds.filter((id) => typeof id === "string" && id)
      : [];
    return { ids, updateTime: row.updateTime || null };
  }

  // The write that leaves `ids` as the waiting list, made only if nobody
  // changed the list since it was read as `current`.
  function pendingWrite(ids, current) {
    const kept = [...new Set(ids)];
    if (kept.length > MAX_PENDING_DELETES) {
      logSafeError("[Claude work] Pending file deletes over the cap", {
        code: "CLAUDE_WORK_PENDING_CAP",
        status: kept.length - MAX_PENDING_DELETES,
      });
    }
    const guard = current?.updateTime ? { updateTime: current.updateTime } : current ? {} : { createOnly: true };
    if (!kept.length) {
      return current ? { type: "delete", collection: CLAUDE_WORK_COLLECTION, id: PENDING_DELETES_ID, ...guard } : null;
    }
    return {
      type: "set",
      collection: CLAUDE_WORK_COLLECTION,
      id: PENDING_DELETES_ID,
      data: { fileIds: kept.slice(-MAX_PENDING_DELETES), updatedAt: now() },
      ...guard,
    };
  }

  // Runs `build` on a fresh read of the waiting list and commits what it
  // returns; a write that lost a race with another one reads again.
  async function changePending(build) {
    for (let attempt = 1; ; attempt += 1) {
      const operations = build(await readPending()).filter(Boolean);
      if (!operations.length) return;
      try {
        await db().commitOperations(operations);
        return;
      } catch (error) {
        if (!isWriteClash(error) || attempt >= WRITE_ATTEMPTS) throw error;
      }
    }
  }

  async function fileInfo(id, signal) {
    const response = await fetchImpl(`${API}/files/${encodeURIComponent(id)}`, { headers: await headers(), signal });
    if (!response.ok) return { id, name: "file", mimeType: "application/octet-stream", size: 0 };
    const data = await response.json();
    return {
      id,
      name: clean(String(data?.filename || "file").split(/[\\/]/u).pop(), 120) || "file",
      mimeType: clean(data?.mime_type, 120) || "application/octet-stream",
      size: Number(data?.size_bytes) || 0,
    };
  }

  async function run(ownerId, input = {}) {
    const key = ownerKey(ownerId);
    const task = clean(input.task, CLAUDE_WORK_LIMITS.task);
    if (!task) throw new ClaudeWorkError("Напиши задачата за Claude.");
    // RADKO 15.12: „Работа с Claude“ is on again (it was off since 28.11,
    // „само Google“). Without the key it says so plainly.
    if (!connected()) {
      throw new ClaudeWorkError("„Работа с Claude“ не е настроена: липсва ключът за Claude.", 503, "CLAUDE_WORK_NOT_CONFIGURED");
    }
    const skills = Array.isArray(input.skills) ? input.skills.map(String) : [];
    const instructions = clean(input.instructions, CLAUDE_WORK_LIMITS.instructions);
    const connectors = (Array.isArray(input.connectors) ? input.connectors : [])
      .filter((connector) => typeof connector?.url === "string" && connector.url.startsWith("https://"))
      .slice(0, 3);
    const signal = AbortSignal.timeout(CLAUDE_WORK_LIMITS.timeoutMs);
    const messages = [{ role: "user", content: task }];
    const content = [];
    let containerId = "";
    let usedModel = model();
    let stopReason = "";
    for (let step = 0; step <= CLAUDE_WORK_LIMITS.continuations; step++) {
      const body = {
        ...buildClaudeWorkRequest({ model: usedModel, task, skills, webSearch: Boolean(input.webSearch), instructions, connectors, containerId }),
        messages,
      };
      let response;
      try {
        response = await fetchImpl(`${API}/messages`, {
          method: "POST",
          headers: await headers({ "Content-Type": "application/json", "anthropic-beta": claudeWorkBetas(body) }),
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (error?.name === "TimeoutError" || error?.name === "AbortError") {
          throw new ClaudeWorkError("Задачата отне твърде много време. Раздели я на по-малки части.", 504, "CLAUDE_WORK_TIMEOUT");
        }
        throw error;
      }
      if (!response.ok) {
        console.error(`[Claude work] Upstream request failed: ${response.status} ${await describeError(response)}`);
        throw new ClaudeWorkError(`Claude върна грешка ${response.status}. Опитай пак.`, 502, "CLAUDE_WORK_UPSTREAM");
      }
      const data = await response.json();
      usedModel = data?.model || usedModel;
      containerId = data?.container?.id || containerId;
      stopReason = data?.stop_reason || "";
      const blocks = Array.isArray(data?.content) ? data.content : [];
      content.push(...blocks);
      if (stopReason !== "pause_turn") break;
      // The server paused a long tool loop: send its turn back to go on.
      messages.push({ role: "assistant", content: blocks });
    }
    if (stopReason === "refusal") throw new ClaudeWorkError("Claude отказа тази задача.", 422, "CLAUDE_WORK_REFUSED");
    const fileIds = collectFileIds(content);
    const files = [];
    for (const id of fileIds.slice(0, 10)) files.push({ ...(await fileInfo(id, signal)), createdAt: now() });
    if (files.length) {
      const known = (await readFiles(ownerId)).filter((row) => !fileIds.includes(row.id));
      const kept = [...files, ...known].slice(0, CLAUDE_WORK_LIMITS.files);
      await db().commitOperations([
        { type: "set", collection: CLAUDE_WORK_COLLECTION, id: key, data: { files: kept, updatedAt: now() } },
      ]);
    }
    const text = answerText(content).slice(0, CLAUDE_WORK_LIMITS.answer);
    if (!text && !files.length) throw new ClaudeWorkError("Claude не върна резултат. Опитай пак.", 502, "CLAUDE_WORK_EMPTY");
    return {
      text,
      files: files.map(({ createdAt: _createdAt, ...file }) => file),
      model: usedModel,
      ...(stopReason === "max_tokens" || stopReason === "pause_turn" ? { unfinished: true } : {}),
    };
  }

  async function download(ownerId, fileId) {
    const file = (await readFiles(ownerId)).find((row) => row.id === fileId);
    if (!file) throw new ClaudeWorkError("Файлът не е намерен.", 404, "CLAUDE_WORK_FILE_NOT_FOUND");
    const response = await fetchImpl(`${API}/files/${encodeURIComponent(fileId)}/content`, {
      headers: await headers(),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new ClaudeWorkError("Файлът вече не е достъпен.", 410, "CLAUDE_WORK_FILE_GONE");
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > CLAUDE_WORK_LIMITS.fileBytes) throw new ClaudeWorkError("Файлът е твърде голям.", 413, "CLAUDE_WORK_FILE_TOO_BIG");
    return { name: file.name, mimeType: file.mimeType, body };
  }

  return {
    skills: () => Object.entries(CLAUDE_WORK_SKILLS).map(([id, label]) => ({ id, label })),
    run,
    download,
    async listFiles(ownerId) {
      return (await readFiles(ownerId)).map(({ id, name, mimeType, size, createdAt }) => ({ id, name, mimeType, size, createdAt }));
    },
    // The data copy (accountDataService.js): the list of files Claude made
    // for the person. The files stay at Anthropic, and their ids there stay
    // out of the copy. No call to Anthropic is made.
    async exportAll(ownerId) {
      return (await readFiles(ownerId)).filter(Boolean).map((file) => ({
        name: file.name ?? null,
        mimeType: file.mimeType ?? null,
        size: file.size ?? null,
        createdAt: file.createdAt ?? null,
      }));
    },
    // Account deletion: the person's files at Anthropic are deleted, then
    // the list goes. A file whose delete Anthropic does not confirm (no key,
    // an error, no answer) does not stop the account deletion: its id moves
    // to the waiting list in the same write that deletes the person's list,
    // and the cleanup tries it again. Only a list that cannot be read or
    // written stops it, and then deleting the account can be tried again.
    async clear(ownerId) {
      const key = ownerKey(ownerId);
      const files = await readFiles(ownerId);
      const ids = [...new Set(files.map((file) => file?.id).filter((id) => typeof id === "string" && id))];
      const { done, failed, failure } = await deleteAllAtAnthropic(ids);
      if (failure) logSafeError("[Claude work] File delete failed", failure);
      const removeList = { type: "delete", collection: CLAUDE_WORK_COLLECTION, id: key };
      if (!failed.length) {
        await db().commitOperations([removeList]);
      } else {
        await changePending((current) => [pendingWrite([...(current?.ids || []), ...failed], current), removeList]);
      }
      return { deleted: done.length, waiting: failed.length };
    },
    // The cleanup's step: up to 20 waiting files are deleted at Anthropic,
    // in order, until one is not confirmed. Deleted ones (or ones already
    // gone) leave the list; the one that was not confirmed moves to its end
    // and the ones not tried keep their place, so one file that keeps
    // failing never holds up the others. Without the key nothing can be
    // deleted, and the list waits as it is.
    async retryPendingDeletes({ limit = PENDING_RETRY_LIMIT } = {}) {
      if (!connected()) return 0;
      const pending = await readPending();
      if (!pending?.ids.length) return 0;
      const { done, failed, failure } = await deleteAllAtAnthropic(pending.ids.slice(0, limit));
      if (failure) logSafeError("[Claude work] Pending file delete failed", failure);
      // Only the first id of `failed` was tried; the rest were not.
      const tried = failed.slice(0, 1);
      if (!done.length && pending.ids.length <= tried.length) return 0;
      const gone = new Set(done);
      const retry = new Set(tried);
      await changePending((current) => {
        if (!current) return [];
        const stay = current.ids.filter((id) => !gone.has(id) && !retry.has(id));
        return [pendingWrite([...stay, ...current.ids.filter((id) => retry.has(id))], current)];
      });
      return done.length;
    },
  };
}

let defaultService;
export function getClaudeWorkService() {
  return (defaultService ||= createClaudeWorkService());
}

// For the site's cleanup (periodicCleanupService.js): how many waiting
// files were deleted at Anthropic in this run.
export function retryPendingClaudeWorkDeletes() {
  return getClaudeWorkService().retryPendingDeletes();
}
