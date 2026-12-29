import { createHash, randomUUID } from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  deleteAllOwnerDocuments,
  listAllOwnerDocuments,
} from "./firestoreTaskStore.js";
import {
  latestMainSessionFor,
  googleConnectionFor,
  googleFetch,
} from "./googleDriveService.js";
import { getToolSwitchService } from "./toolSwitchService.js";
import { personalSkillWorkerOidcConfig } from "./personalSkillWorkerAuth.js";
import {
  PersonalSkillError,
  listPersonalSkills,
  personalSkillDefinition,
  validatePersonalSkillInput,
  executePersonalSkill,
} from "./personalSkillRegistry.js";
import {
  calendarWindow,
  dateInZone,
  nextScheduledAt,
  validateSchedule,
} from "./personalSkillSchedule.js";

export const PERSONAL_SKILL_COLLECTION = "synchron-personal-skill-jobs-v1";
const QUOTA_COLLECTION = "synchron-personal-skill-quota-v1";
const JOB_LIMIT = 25;
const NEVER = Number.MAX_SAFE_INTEGER;
const LEASE_MS = 60_000;
const TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const TERMINAL = new Set(["completed", "cancelled"]);
const ACTIVE = new Set(["queued", "retry_wait", "running"]);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const ownerKey = (id) => {
  if (typeof id !== "string" || !id.trim() || id.length > 200)
    throw new PersonalSkillError(
      "Влез в профила си.",
      401,
      "PERSONAL_SKILL_AUTH_REQUIRED",
    );
  return hash(`personal-skill-job\0${id}`);
};
const conflict = (error) =>
  [409, 412].includes(Number(error?.upstreamStatus)) ||
  ["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION", "NOT_FOUND"].includes(
    error?.upstreamErrorStatus,
  );
const invalid = (message) => new PersonalSkillError(message);
const notFound = () =>
  new PersonalSkillError(
    "Задачата не е намерена.",
    404,
    "PERSONAL_SKILL_JOB_NOT_FOUND",
  );
const denied = () =>
  new PersonalSkillError(
    "Свържи и разреши собствен календар; продължи задачата изрично.",
    403,
    "PERSONAL_SKILL_PERMISSION_REQUIRED",
  );
const busy = () =>
  new PersonalSkillError(
    "Задачата е променена. Обнови и опитай отново.",
    409,
    "PERSONAL_SKILL_CONFLICT",
  );
const deleting = () =>
  new PersonalSkillError(
    "Изтриването на профила е започнало; личните задачи са спрени.",
    409,
    "PERSONAL_SKILL_ACCOUNT_DELETING",
  );
const calendarScopes = new Set(
  [
    "calendar",
    "calendar.readonly",
    "calendar.events",
    "calendar.events.readonly",
  ].map((scope) => `https://www.googleapis.com/auth/${scope}`),
);
const iso = (value) => new Date(value).toISOString();

// The owner identity is intentionally treated as a member for background
// Google access. This prevents a legacy account-less owner token from ever
// being selected by a queued job, even if its tenant label was compromised.
async function defaultCalendarSession(ownerId) {
  const off = await getToolSwitchService().capabilitiesOff(ownerId);
  if (off?.unavailable)
    throw new PersonalSkillError(
      "Правата не могат да се проверят.",
      503,
      "PERSONAL_SKILL_PERMISSION_UNAVAILABLE",
    );
  if (off?.has("calendar.read")) throw denied();
  const identity = { memoryOwnerId: ownerId, role: "member" };
  const sessionId = await latestMainSessionFor(identity);
  const connection = sessionId
    ? await googleConnectionFor(sessionId, identity)
    : null;
  if (!connection?.scopes?.some((scope) => calendarScopes.has(scope)))
    throw denied();
  return sessionId;
}

async function defaultReadCalendar(sessionId, { date, timezone, signal }) {
  const params = new URLSearchParams({
    ...calendarWindow(date, timezone),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "50",
    timeZone: timezone,
  });
  // Reuse the production Google OAuth adapter, not the global owner session.
  // The timeout is passed into both token refresh and calendar fetch.
  const response = await googleFetch(
    sessionId,
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`,
    {},
    (url, options) => fetch(url, { ...options, signal }),
    "Google Calendar",
  );
  const payload = await response.json();
  const items = Array.isArray(payload?.items)
    ? payload.items
    : payload?.kind === "calendar#events" && payload.items === undefined
      ? []
      : null;
  if (!items) throw new Error("Invalid Calendar result");
  return {
    events: items.map((event) => ({
      id: event.id,
      title: event.summary || "Събитие без заглавие",
      start: event.start?.dateTime || event.start?.date,
      end: event.end?.dateTime || event.end?.date,
      allDay: Boolean(event.start?.date && !event.start?.dateTime),
    })),
    truncated: Boolean(payload.nextPageToken),
  };
}

function resultView(result, includeBody = false) {
  if (!result) return null;
  return {
    ...result,
    artifacts: result.artifacts.map((item) => {
      if (includeBody) return item;
      const { base64, ...manifest } = item;
      return manifest;
    }),
  };
}
function jobView(job, { exportData = false } = {}) {
  return {
    id: job.id,
    title: job.title,
    skillId: job.skillId,
    version: job.version,
    schedule: job.schedule,
    timezone: job.timezone,
    localTime: job.localTime,
    weekday: job.weekday,
    status: job.status,
    permissions: job.permissions,
    budgetUnits: job.budgetUnits,
    nextRunAt: job.nextRunAt,
    nextAttemptAt: job.status === "retry_wait" ? iso(job.nextWakeAt) : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    lastError: job.lastError || null,
    attempt: job.attempt,
    lastRunAt: job.lastRunAt || null,
    checkpoint: job.checkpoint,
    history: job.history || [],
    result: resultView(job.result, exportData),
    ...(exportData ? { input: job.input } : {}),
  };
}
export function createPersonalSkillService({
  store,
  env = process.env,
  now = Date.now,
  calendarSession = defaultCalendarSession,
  readCalendar = defaultReadCalendar,
  leaseId = randomUUID,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));
  const time = () => Number(now());
  const get = (id) =>
    db().get(PERSONAL_SKILL_COLLECTION, id, { includeMetadata: true });
  const getQuota = (key) =>
    db().get(QUOTA_COLLECTION, key, { includeMetadata: true });
  const requireActiveQuota = async (key) => {
    const quota = await getQuota(key);
    if (quota?.data?.deleted) throw deleting();
    return quota;
  };
  const getOwned = async (ownerId, id) => {
    const key = ownerKey(ownerId);
    if (!/^[a-f0-9]{64}$/u.test(id || "")) throw notFound();
    const row = await get(id);
    if (!row || row.data.ownerHash !== key) throw notFound();
    await requireActiveQuota(key);
    return row;
  };
  // Claim and final commit share the quota document's version fence. A
  // tombstone won by account deletion prevents either from writing, even
  // before the job document is deleted. This is a Firestore atomic commit.
  const setActive = async (row, data, quota) => {
    if (!row?.updateTime || !quota?.updateTime || quota.data.deleted)
      throw deleting();
    await db().commitOperations([
      {
        type: "set",
        collection: QUOTA_COLLECTION,
        id: data.ownerHash,
        data: quota.data,
        updateTime: quota.updateTime,
      },
      {
        type: "set",
        collection: PERSONAL_SKILL_COLLECTION,
        id: row.id,
        data,
        updateTime: row.updateTime,
      },
    ]);
  };
  const timestamp = () => iso(time());
  const checkPoint = (status) => ({ status, at: timestamp() });
  async function list(ownerId) {
    if ((await getQuota(ownerKey(ownerId)))?.data?.deleted) return [];
    const rows = await db().queryEqual(
      PERSONAL_SKILL_COLLECTION,
      "ownerHash",
      ownerKey(ownerId),
      JOB_LIMIT,
    );
    return rows
      .map(({ data }) => jobView(data))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async function exportAll(ownerId) {
    // A partially failed account deletion may leave real data. Export
    // includes that data until cleanup succeeds, even though jobs cannot run.
    return (
      await listAllOwnerDocuments(
        db(),
        PERSONAL_SKILL_COLLECTION,
        ownerKey(ownerId),
      )
    ).map(({ data }) => jobView(data, { exportData: true }));
  }
  async function clear(ownerId) {
    const key = ownerKey(ownerId);
    // Set a durable minimal deletion tombstone BEFORE touching job documents.
    // Existing authenticated tabs cannot recreate tasks between cleanup and
    // Identity Platform deletion. Retain the tombstone even if a later account
    // cleanup step fails: only account deletion is allowed to be retried.
    let fenced = false;
    for (let retry = 0; retry < 5; retry++) {
      const quota = await getQuota(key);
      if (quota?.data?.deleted) {
        fenced = true;
        break;
      }
      if (quota && !quota.updateTime)
        throw new Error("Missing quota precondition");
      try {
        await db().set(
          QUOTA_COLLECTION,
          key,
          { deleted: true, count: 0 },
          quota ? { updateTime: quota.updateTime } : { createOnly: true },
        );
        fenced = true;
        break;
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    if (!fenced) throw busy();
    // Deletion of all scoped jobs is idempotent. No job input/artifact or
    // OAuth credential survives; only one irreversible tenant hash fence.
    return deleteAllOwnerDocuments(db(), PERSONAL_SKILL_COLLECTION, key);
  }
  const sessionFingerprint = (sessionId) =>
    hash(`background-calendar\0${sessionId}`);
  async function getCalendarBinding(ownerId) {
    const sessionId = await calendarSession(ownerId);
    if (!sessionId) throw denied();
    return { sessionId, fingerprint: sessionFingerprint(sessionId) };
  }
  async function create(ownerId, request = {}) {
    const key = ownerKey(ownerId);
    await requireActiveQuota(key);
    const skill = personalSkillDefinition(request.skillId);
    const input = validatePersonalSkillInput(skill, request.input || {});
    const schedule = validateSchedule(request, skill);
    if (
      !Array.isArray(request.permissions) ||
      request.permissions.length !== skill.capabilities.length ||
      !skill.capabilities.every((cap) => request.permissions.includes(cap))
    )
      throw denied();
    const budgetUnits = request.budgetUnits;
    if (
      !Number.isInteger(budgetUnits) ||
      budgetUnits < skill.costUnits ||
      budgetUnits > skill.maximumUnits
    )
      throw new PersonalSkillError(
        "Тези задачи използват само безплатния локален процес (0 AI единици).",
        400,
        "PERSONAL_SKILL_BUDGET_LIMIT",
      );
    const title = request.title === undefined ? skill.title : request.title;
    if (
      typeof title !== "string" ||
      !title.trim() ||
      title.length > 100 ||
      /[\u0000-\u001f\u007f]/u.test(title)
    )
      throw invalid("Невалидно заглавие.");
    const idempotencyKey = request.idempotencyKey;
    if (
      typeof idempotencyKey !== "string" ||
      !/^[a-zA-Z0-9_-]{16,100}$/u.test(idempotencyKey)
    )
      throw invalid("Липсва валиден ключ за еднократно създаване.");
    const id = hash(`${key}\0${idempotencyKey}`);
    const values = {
      title: title.trim(),
      skillId: skill.id,
      version: skill.version,
      input,
      ...schedule,
      permissions: skill.capabilities,
      budgetUnits,
    };
    const requestHash = hash(JSON.stringify(values));
    const existing = async () => {
      await requireActiveQuota(key);
      const prior = await get(id);
      if (!prior) return null;
      if (
        prior.data.ownerHash !== key ||
        prior.data.requestHash !== requestHash
      )
        throw busy();
      return jobView(prior.data);
    };
    const prior = await existing();
    if (prior) return prior;
    // Consent is bound to the exact existing connection, not a token or a
    // later account. Reconnecting requires explicit resume with new binding.
    const calendarBinding = skill.capabilities.includes("calendar.read")
      ? (await getCalendarBinding(ownerId)).fingerprint
      : null;
    const at = time();
    const manual = schedule.schedule === "manual";
    const scheduledAt = manual ? null : nextScheduledAt(schedule, at);
    const initialStatus = manual ? "ready" : "queued";
    const job = {
      ...values,
      id,
      ownerHash: key,
      ownerId,
      requestHash,
      calendarBinding,
      status: initialStatus,
      manualActivated: !manual,
      createdAt: iso(at),
      updatedAt: iso(at),
      nextRunAt: scheduledAt === null ? null : iso(scheduledAt),
      occurrenceAt: scheduledAt,
      nextWakeAt: scheduledAt ?? NEVER,
      lease: null,
      attempt: 0,
      lastError: null,
      lastRunAt: null,
      checkpoint: { status: initialStatus, at: iso(at) },
      result: null,
      history: [],
    };
    for (let retry = 0; retry < 5; retry++) {
      const quota = await requireActiveQuota(key);
      const count = Number(quota?.data?.count || 0);
      if (!Number.isInteger(count) || count < 0 || count >= JOB_LIMIT) {
        const duplicate = await existing();
        if (duplicate) return duplicate;
        throw new PersonalSkillError(
          "Лимит на запазените задачи. Премахни ненужна приключена задача.",
          409,
          "PERSONAL_SKILL_JOB_LIMIT",
        );
      }
      if (quota && !quota.updateTime)
        throw new Error("Missing quota precondition");
      try {
        await db().commitOperations([
          {
            type: "set",
            collection: QUOTA_COLLECTION,
            id: key,
            data: { count: count + 1 },
            ...(quota
              ? { updateTime: quota.updateTime }
              : { createOnly: true }),
          },
          {
            type: "set",
            collection: PERSONAL_SKILL_COLLECTION,
            id,
            data: job,
            createOnly: true,
          },
        ]);
        return jobView(job);
      } catch (error) {
        if (!conflict(error)) throw error;
        const duplicate = await existing();
        if (duplicate) return duplicate;
      }
    }
    throw busy();
  }
  async function remove(ownerId, id) {
    const key = ownerKey(ownerId);
    for (let retry = 0; retry < 5; retry++) {
      const row = await getOwned(ownerId, id);
      if (!TERMINAL.has(row.data.status) && row.data.status !== "failed")
        throw busy();
      const quota = await requireActiveQuota(key);
      if (!quota?.updateTime) throw busy();
      try {
        await db().commitOperations([
          {
            type: "delete",
            collection: PERSONAL_SKILL_COLLECTION,
            id,
            updateTime: row.updateTime,
          },
          {
            type: "set",
            collection: QUOTA_COLLECTION,
            id: key,
            updateTime: quota.updateTime,
            data: { count: Math.max(0, quota.data.count - 1) },
          },
        ]);
        return true;
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    throw busy();
  }
  async function action(ownerId, id, operation) {
    for (let retry = 0; retry < 5; retry++) {
      const row = await getOwned(ownerId, id);
      const job = row.data;
      if (TERMINAL.has(job.status)) return jobView(job);
      const next = { ...job, updatedAt: timestamp(), lease: null };
      if (operation === "pause") {
        next.status = "paused";
        next.nextWakeAt = NEVER;
      } else if (operation === "cancel") {
        next.status = "cancelled";
        next.nextWakeAt = NEVER;
        next.nextRunAt = null;
      } else if (operation === "resume") {
        if (!["paused", "waiting_permission", "failed"].includes(job.status))
          return jobView(job);
        if (job.permissions.includes("calendar.read"))
          next.calendarBinding = (
            await getCalendarBinding(ownerId)
          ).fingerprint;
        const ready = job.schedule === "manual" && !job.manualActivated;
        next.status = ready ? "ready" : "queued";
        next.nextWakeAt = ready ? NEVER : Math.max(time(), job.occurrenceAt);
        next.lastError = null;
        next.attempt = 0;
      } else throw invalid("Неподдържано действие.");
      next.checkpoint = checkPoint(next.status);
      try {
        const quota = await requireActiveQuota(job.ownerHash);
        await setActive(row, next, quota);
        return jobView(next);
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    throw busy();
  }
  async function claim(id, ownerId = null) {
    const row = ownerId ? await getOwned(ownerId, id) : await get(id);
    if (!row) return null;
    const job = row.data;
    const at = time();
    if (
      !ACTIVE.has(job.status) ||
      job.nextWakeAt > at ||
      (job.lease && job.lease.until > at)
    )
      return null;
    if (job.schedule === "manual" && !job.manualActivated) return null;
    const quota = await getQuota(job.ownerHash);
    if (!quota?.updateTime || quota.data.deleted) return null;
    if (job.attempt >= MAX_ATTEMPTS) {
      try {
        await setActive(
          row,
          {
            ...job,
            status: "failed",
            lastError: "PERSONAL_SKILL_RETRY_LIMIT",
            nextWakeAt: NEVER,
            lease: null,
            updatedAt: timestamp(),
            checkpoint: checkPoint("failed"),
          },
          quota,
        );
      } catch (error) {
        if (!conflict(error)) throw error;
      }
      return null;
    }
    const lease = { id: leaseId(), until: at + LEASE_MS };
    const next = {
      ...job,
      status: "running",
      attempt: job.attempt + 1,
      lease,
      nextWakeAt: lease.until,
      updatedAt: iso(at),
      checkpoint: { status: "running", at: iso(at) },
    };
    try {
      await setActive(row, next, quota);
      return next;
    } catch (error) {
      if (conflict(error)) return null;
      throw error;
    }
  }
  async function finish(job, executionPath, outcome, errorCode = null) {
    const row = await get(job.id);
    // No stale worker can overwrite pause/cancel/delete or a newer lease.
    if (
      !row ||
      row.data.ownerHash !== job.ownerHash ||
      row.data.lease?.id !== job.lease.id ||
      row.data.status !== "running" ||
      row.data.lease.until <= time()
    )
      return false;
    const quota = await getQuota(job.ownerHash);
    if (!quota?.updateTime || quota.data.deleted) return false;
    const data = { ...row.data, lease: null, updatedAt: timestamp() };
    if (outcome) {
      const at = time();
      // All externally visible effects are a single atomic record update.
      // A retry can repeat a read, not commit two artifacts for the occurrence.
      const result = {
        ...outcome,
        occurrenceId: hash(`${job.id}\0${job.occurrenceAt}`),
        occurrenceAt: iso(job.occurrenceAt),
        completedAt: iso(at),
        costUnits: 0,
        aiProviderCalled: false,
        // Assigned by the server dispatch path, never request metadata.
        // Same atomic commit as the result; not evidence of an automatic trigger.
        executionPath,
      };
      const future = nextScheduledAt(job, Math.max(at, job.occurrenceAt));
      Object.assign(data, {
        result,
        status: future === null ? "completed" : "queued",
        lastError: null,
        lastRunAt: iso(at),
        nextRunAt: future === null ? null : iso(future),
        occurrenceAt: future ?? job.occurrenceAt,
        nextWakeAt: future ?? NEVER,
        attempt: 0,
        history: [
          ...(job.history || []),
          {
            occurrenceId: result.occurrenceId,
            occurrenceAt: result.occurrenceAt,
            completedAt: result.completedAt,
            costUnits: result.costUnits,
            executionPath: result.executionPath,
            artifacts: resultView(result).artifacts,
          },
        ].slice(-10),
        checkpoint: { status: "completed", at: iso(at) },
      });
    } else {
      const permission = errorCode === "PERSONAL_SKILL_PERMISSION_REQUIRED";
      const failed =
        errorCode === "PERSONAL_SKILL_INVALID" || job.attempt >= MAX_ATTEMPTS;
      data.status = permission
        ? "waiting_permission"
        : failed
          ? "failed"
          : "retry_wait";
      data.lastError = errorCode || "PERSONAL_SKILL_EXECUTION_FAILED";
      data.nextWakeAt =
        data.status === "retry_wait"
          ? time() + 60_000 * 2 ** (job.attempt - 1)
          : NEVER;
      data.checkpoint = checkPoint(data.status);
    }
    try {
      await setActive(row, data, quota);
      return outcome ? "completed" : data.status;
    } catch (error) {
      if (conflict(error)) return false;
      throw error;
    }
  }
  async function runClaimed(job, executionPath) {
    const controller = new AbortController();
    let timer;
    try {
      const skill = personalSkillDefinition(job.skillId);
      if (
        job.ownerHash !== ownerKey(job.ownerId) ||
        job.version !== skill.version
      )
        throw invalid("Невалидна версия или собственик на умението.");
      if (
        !Number.isInteger(job.budgetUnits) ||
        job.budgetUnits < skill.costUnits ||
        job.budgetUnits > skill.maximumUnits ||
        !Array.isArray(job.permissions) ||
        job.permissions.length !== skill.capabilities.length ||
        !skill.capabilities.every((cap) => job.permissions.includes(cap))
      )
        throw denied();
      const execute = async () => {
        if (!(await requireActiveQuota(job.ownerHash))) throw deleting();
        const context = {
          date: dateInZone(job.occurrenceAt, job.timezone),
          timezone: job.timezone,
          at: timestamp(),
        };
        if (skill.capabilities.includes("calendar.read")) {
          const binding = await getCalendarBinding(job.ownerId);
          if (binding.fingerprint !== job.calendarBinding) throw denied();
          controller.signal.throwIfAborted();
          const live = await get(job.id);
          if (
            live?.data?.lease?.id !== job.lease.id ||
            live.data.status !== "running" ||
            live.data.lease.until <= time()
          )
            throw new Error("Lease expired");
          if (!(await requireActiveQuota(job.ownerHash))) throw deleting();
          controller.signal.throwIfAborted();
          Object.assign(
            context,
            await readCalendar(binding.sessionId, {
              ...context,
              signal: controller.signal,
            }),
            { at: timestamp() },
          );
          controller.signal.throwIfAborted();
          // Recheck the connection and tool switch before retaining personal
          // data, even if the user revoked while the read was in flight.
          if (
            (await getCalendarBinding(job.ownerId)).fingerprint !==
            job.calendarBinding
          )
            throw denied();
        }
        controller.signal.throwIfAborted();
        return executePersonalSkill(
          skill,
          validatePersonalSkillInput(skill, job.input),
          context,
        );
      };
      const outcome = await Promise.race([
        execute(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(
              new PersonalSkillError(
                "Изтече времето за изпълнение.",
                503,
                "PERSONAL_SKILL_TIMEOUT",
              ),
            );
          }, timeoutMs);
        }),
      ]);
      clearTimeout(timer);
      return await finish(job, executionPath, outcome);
    } catch (error) {
      const code =
        error?.status === 401 || error?.status === 403
          ? "PERSONAL_SKILL_PERMISSION_REQUIRED"
          : [
                "PERSONAL_SKILL_INVALID",
                "PERSONAL_SKILL_TIMEOUT",
                "PERSONAL_SKILL_PERMISSION_UNAVAILABLE",
              ].includes(error?.code)
            ? error.code
            : "PERSONAL_SKILL_EXECUTION_FAILED";
      return finish(job, executionPath, null, code); // no raw upstream errors or inputs in logs
    } finally {
      clearTimeout(timer);
    }
  }
  async function run(ownerId, id) {
    // A one-shot is not authorized to run merely by creating a record. The
    // explicit Run call atomically activates it; only then may cron recover it.
    for (let retry = 0; retry < 5; retry++) {
      const row = await getOwned(ownerId, id);
      if (row.data.schedule !== "manual" || row.data.status !== "ready") break;
      const at = time();
      const quota = await requireActiveQuota(row.data.ownerHash);
      try {
        await setActive(
          row,
          {
            ...row.data,
            status: "queued",
            manualActivated: true,
            occurrenceAt: at,
            nextRunAt: iso(at),
            nextWakeAt: at,
            updatedAt: iso(at),
            checkpoint: { status: "queued", at: iso(at) },
          },
          quota,
        );
        break;
      } catch (error) {
        if (!conflict(error)) throw error;
        if (retry === 4) throw busy();
      }
    }
    const job = await claim(id, ownerId);
    if (job) await runClaimed(job, "interactive");
    return jobView((await getOwned(ownerId, id)).data);
  }
  async function runDue({ maxBatch = 3 } = {}) {
    const limit = Math.max(
      1,
      Math.min(5, Number.isInteger(maxBatch) ? maxBatch : 3),
    );
    const rows = await db().query(PERSONAL_SKILL_COLLECTION, {
      filters: [
        { field: "nextWakeAt", op: "LESS_THAN_OR_EQUAL", value: time() },
      ],
      orderBy: { field: "nextWakeAt", direction: "ASCENDING" },
      limit,
    });
    let claimed = 0,
      committed = 0,
      completed = 0,
      workerErrors = 0;
    for (const { id } of rows) {
      try {
        const job = await claim(id);
        if (!job) continue;
        claimed++;
        const outcome = await runClaimed(job, "due_worker");
        if (outcome) committed++;
        if (outcome === "completed") completed++;
      } catch {
        // A store/worker failure in one row must not stop later due rows.
        // Leave the original lease/occurrence recovery intact; no extra
        // claim, replay, error details or synthetic completion here.
        workerErrors++;
      }
    }
    // Internal cron response reveals no job IDs, owner IDs or artifact data.
    return {
      checked: rows.length,
      claimed,
      committed,
      completed,
      checkedAt: timestamp(),
      ...(workerErrors ? { workerErrors } : {}),
    };
  }
  async function artifact(ownerId, id, artifactId, rawSearch = "") {
    // Ownership is checked before inspecting any receipt. Only a genuinely
    // unpinned legacy URL (zero query keys) may return the latest file.
    const { data } = await getOwned(ownerId, id);
    if (typeof rawSearch !== "string") throw invalid("Невалидно доказателство за файла.");
    // Parse the original search, not Express's configurable nested parser:
    // bracket aliases, duplicate keys and unknown keys must never turn into
    // a legacy request by being dropped or interpreted as objects.
    const receipt = new URLSearchParams(rawSearch);
    const keys = [...receipt.keys()];
    const pinned = keys.length !== 0;
    const occurrenceId = receipt.get("occurrenceId");
    const sha256 = receipt.get("sha256");
    if (pinned && (
      keys.length !== 2 || receipt.getAll("occurrenceId").length !== 1 || receipt.getAll("sha256").length !== 1 ||
      !/^[a-f0-9]{64}$/u.test(occurrenceId || "") || !/^[a-f0-9]{64}$/u.test(sha256 || "")
    )) throw invalid("Невалидно доказателство за файла.");
    const item = data.result?.artifacts?.find((part) => part.id === artifactId);
    // Compare the exact occurrence and digest from the displayed manifest
    // against the same owned snapshot from which bytes will be returned.
    // A recurring skill can reuse artifact IDs; never silently serve a newer
    // occurrence instead of the displayed one.
    if (pinned && (data.result?.occurrenceId !== occurrenceId || item?.sha256 !== sha256))
      throw new PersonalSkillError(
        "Файлът е от друго изпълнение. Обнови задачата и прегледай новия резултат.",
        409,
        "PERSONAL_SKILL_ARTIFACT_STALE",
      );
    if (!item) throw notFound();
    const bytes = Buffer.from(item.base64, "base64");
    if (bytes.length !== item.bytes || hash(bytes) !== item.sha256)
      throw new PersonalSkillError(
        "Артефактът не може да бъде проверен.",
        503,
        "PERSONAL_SKILL_ARTIFACT_INVALID",
      );
    return { ...item, bytes };
  }
  return {
    list,
    create,
    action,
    remove,
    run,
    runDue,
    artifact,
    exportAll,
    clear,
    catalog: listPersonalSkills,
    workerConfigured: Buffer.byteLength(env.REMINDER_CRON_SECRET || "") >= 32 ||
      personalSkillWorkerOidcConfig(env) !== null,
  };
}
let singleton;
export const getPersonalSkillService = () =>
  (singleton ||= createPersonalSkillService());
