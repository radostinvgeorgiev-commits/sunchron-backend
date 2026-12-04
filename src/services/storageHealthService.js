import { createFirestoreMemoryStore } from "./firestoreMemoryStore.js";
import {
  isFirestoreMemoryConfigured,
  resolveFirestoreDatabaseId,
  resolveFirestoreProjectId,
} from "../config/memoryBackend.js";
import {
  getUserAuthProvider,
  isUserAuthConfigured,
  isUserRegistrationEnabled,
} from "./userAuthService.js";

const DEFAULT_DEPENDENCY_TIMEOUT_MS = 5_000;

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function withTimeout(promise, timeoutMs, code) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(code);
      error.code = code;
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function safeErrorCode(error, fallback) {
  const code = String(error?.code || "").trim();
  return /^[A-Z0-9_]{3,80}$/u.test(code) ? code : fallback;
}

export async function inspectStorageDependencies({
  env = process.env,
  loadFirestoreStore = createFirestoreMemoryStore,
  getAuthStatus = (runtimeEnv) => ({
    configured: isUserAuthConfigured(runtimeEnv),
    provider: getUserAuthProvider(runtimeEnv),
    registrationEnabled: isUserRegistrationEnabled(runtimeEnv),
  }),
  timeoutMs = env.STORAGE_HEALTH_TIMEOUT_MS,
  now = () => new Date(),
} = {}) {
  const boundedTimeoutMs = parsePositiveInteger(
    timeoutMs,
    DEFAULT_DEPENDENCY_TIMEOUT_MS,
  );
  let firestore;
  try {
    const response = await withTimeout(
      loadFirestoreStore({ env }).probe(),
      boundedTimeoutMs,
      "FIRESTORE_TIMEOUT",
    );
    const healthy = response?.status === "green";
    firestore = {
      status: healthy ? "healthy" : "unavailable",
      databaseStatus: response?.status || "unknown",
      readOnlyCheck: true,
      errorCode: healthy ? null : "FIRESTORE_UNAVAILABLE",
    };
  } catch (error) {
    firestore = {
      status: "unavailable",
      databaseStatus: "unavailable",
      readOnlyCheck: true,
      errorCode: safeErrorCode(error, "FIRESTORE_UNAVAILABLE"),
    };
  }

  const auth = getAuthStatus(env);
  const identityPlatform = {
    status: auth.configured ? "healthy" : "unavailable",
    provider: auth.provider,
    registrationEnabled: auth.registrationEnabled === true,
    errorCode: auth.configured ? null : "IDENTITY_PLATFORM_NOT_CONFIGURED",
  };
  const healthy =
    firestore.status === "healthy" && identityPlatform.status === "healthy";
  return {
    status: healthy ? "healthy" : "unavailable",
    checkedAt: now().toISOString(),
    checks: { firestore, identityPlatform },
  };
}

const FIRESTORE_ADMIN_ORIGIN = "https://firestore.googleapis.com";
const DEFAULT_BACKUP_TIMEOUT_MS = 8_000;
const HOUR_MS = 60 * 60 * 1000;
// A backup counts as fresh if it is younger than its schedule plus a margin:
// a daily schedule within 36 hours, a weekly one within 8 days.
const MAX_BACKUP_AGE_MS = { daily: 36 * HOUR_MS, weekly: 8 * 24 * HOUR_MS };

function backupError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

async function readAdminJson(url, { fetchImpl, authorization, timeoutMs }) {
  const response = await withTimeout(
    fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: authorization },
    }),
    timeoutMs,
    "FIRESTORE_BACKUP_STATUS_TIMEOUT",
  );
  if (response?.status === 401 || response?.status === 403) {
    throw backupError("FIRESTORE_BACKUP_PERMISSION_DENIED");
  }
  if (!response?.ok) throw backupError("FIRESTORE_BACKUP_STATUS_UNAVAILABLE");
  return response.json();
}

function headerValue(headers) {
  if (headers && typeof headers.get === "function") {
    return headers.get("authorization") || "";
  }
  return headers?.Authorization || headers?.authorization || "";
}

async function defaultAuthorization() {
  const { createGoogleAuthClient } = await import("./googleAdcAuth.js");
  const client = await createGoogleAuthClient();
  return headerValue(await client.getRequestHeaders());
}

function longestRetentionDays(schedules) {
  const days = schedules
    .map((schedule) => Number.parseFloat(String(schedule?.retention || "")))
    .filter((seconds) => Number.isFinite(seconds) && seconds > 0)
    .map((seconds) => Math.round(seconds / 86_400));
  return days.length ? Math.max(...days) : null;
}

function pointInTimeRecoveryOf(database) {
  const value = database?.pointInTimeRecoveryEnablement;
  if (value === "POINT_IN_TIME_RECOVERY_ENABLED") return true;
  if (value === "POINT_IN_TIME_RECOVERY_DISABLED") return false;
  return null;
}

function recurrenceOf(schedule) {
  if (schedule?.dailyRecurrence) return "daily";
  if (schedule?.weeklyRecurrence) return "weekly";
  return null;
}

// Reads, never writes: the database's backup schedules and its backups
// (Firestore Admin API). It shows that a recent backup exists; it does not
// prove a restore works, so restoreTested and provesRestore stay false.
export async function inspectStorageBackups({
  env = process.env,
  fetchImpl = globalThis.fetch,
  loadAuthorization = defaultAuthorization,
  timeoutMs = env.STORAGE_BACKUP_TIMEOUT_MS,
  now = () => new Date(),
} = {}) {
  const checkedAt = now();
  const base = {
    readOnlyCheck: true,
    restoreTested: false,
    provesRestore: false,
  };
  const report = (status, firestore) => ({
    status,
    checkedAt: checkedAt.toISOString(),
    checks: { firestore: { status, ...base, ...firestore } },
  });

  const projectId = resolveFirestoreProjectId(env);
  const databaseId = resolveFirestoreDatabaseId(env);
  if (!isFirestoreMemoryConfigured(env) || typeof fetchImpl !== "function") {
    return report("unverified", {
      errorCode: "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
      reason:
        "Firestore backup schedules and restore points must be verified in Google Cloud Console.",
    });
  }

  const boundedTimeoutMs = parsePositiveInteger(
    timeoutMs,
    DEFAULT_BACKUP_TIMEOUT_MS,
  );
  const database = `projects/${projectId}/databases/${databaseId}`;
  try {
    const authorization = await withTimeout(
      loadAuthorization(),
      boundedTimeoutMs,
      "FIRESTORE_BACKUP_STATUS_TIMEOUT",
    );
    if (!authorization) throw backupError("FIRESTORE_BACKUP_PERMISSION_DENIED");
    const request = { fetchImpl, authorization, timeoutMs: boundedTimeoutMs };
    const [schedulesBody, backupsBody, databaseBody] = await Promise.all([
      readAdminJson(
        `${FIRESTORE_ADMIN_ORIGIN}/v1/${encodeURI(database)}/backupSchedules`,
        request,
      ),
      readAdminJson(
        `${FIRESTORE_ADMIN_ORIGIN}/v1/projects/${encodeURIComponent(projectId)}/locations/-/backups`,
        request,
      ),
      // Point-in-time recovery is shown when visible; it never decides the
      // status on its own.
      readAdminJson(
        `${FIRESTORE_ADMIN_ORIGIN}/v1/${encodeURI(database)}`,
        request,
      ).catch(() => null),
    ]);

    const schedules = (schedulesBody?.backupSchedules || []).filter(
      recurrenceOf,
    );
    const recurrences = schedules.map(recurrenceOf);
    const latest = (backupsBody?.backups || [])
      .filter(
        (backup) => backup?.database === database && backup?.state === "READY",
      )
      .map((backup) => Date.parse(backup.snapshotTime))
      .filter(Number.isFinite)
      .sort((a, b) => b - a)[0];
    const facts = {
      scheduleCount: recurrences.length,
      recurrence: recurrences.includes("daily")
        ? "daily"
        : recurrences.includes("weekly")
          ? "weekly"
          : null,
      latestBackupAt: Number.isFinite(latest)
        ? new Date(latest).toISOString()
        : null,
      retentionDays: longestRetentionDays(schedules),
      pointInTimeRecovery: pointInTimeRecoveryOf(databaseBody),
    };

    if (!facts.recurrence) {
      return report("unverified", {
        ...facts,
        errorCode: "FIRESTORE_BACKUP_SCHEDULE_MISSING",
      });
    }
    if (!facts.latestBackupAt) {
      // A schedule turned on recently has not had its first run yet: that is
      // its real state, not a failure.
      const newest = Math.max(
        ...schedules
          .map((schedule) => Date.parse(schedule.createTime))
          .filter(Number.isFinite),
      );
      if (
        Number.isFinite(newest) &&
        checkedAt.getTime() - newest <= MAX_BACKUP_AGE_MS[facts.recurrence]
      ) {
        return report("scheduled", {
          ...facts,
          firstBackupPending: true,
          errorCode: null,
        });
      }
      return report("unverified", {
        ...facts,
        errorCode: "FIRESTORE_BACKUP_NOT_FOUND",
      });
    }
    if (checkedAt.getTime() - latest > MAX_BACKUP_AGE_MS[facts.recurrence]) {
      return report("unverified", {
        ...facts,
        errorCode: "FIRESTORE_BACKUP_STALE",
      });
    }
    return report("verified", { ...facts, errorCode: null });
  } catch (error) {
    return report("unverified", {
      errorCode: safeErrorCode(error, "FIRESTORE_BACKUP_STATUS_UNAVAILABLE"),
    });
  }
}

function objectOrEmpty(value) {
  return value && typeof value === "object" ? value : {};
}

export function verifyReadOnlyBackupReport(report) {
  const payload = objectOrEmpty(report);
  const checks = objectOrEmpty(payload.checks);
  const firestore = objectOrEmpty(checks.firestore);
  const findings = [];
  const readOnlyCheck = firestore.readOnlyCheck === true;
  const restoreTested = firestore.restoreTested === true;
  const provesRestore = firestore.provesRestore === true;

  if (!readOnlyCheck) {
    findings.push("Firestore backup report must confirm readOnlyCheck=true.");
  }
  if (restoreTested) {
    findings.push("Firestore backup report must keep restoreTested=false.");
  }
  if (provesRestore) {
    findings.push("Firestore backup report must keep provesRestore=false.");
  }

  return {
    ok: findings.length === 0,
    status:
      typeof payload.status === "string" && payload.status.trim()
        ? payload.status
        : "unknown",
    checkedAt:
      typeof payload.checkedAt === "string" && payload.checkedAt.trim()
        ? payload.checkedAt
        : null,
    readOnlyCheck,
    restoreTested,
    provesRestore,
    errorCode:
      typeof firestore.errorCode === "string" && firestore.errorCode.trim()
        ? firestore.errorCode
        : "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
    findings,
  };
}

export function createSingleFlightCache(
  loader,
  { ttlMs, now = () => Date.now() },
) {
  let cached = null;
  let inFlight = null;
  return async function loadCached() {
    const currentTime = now();
    if (cached && currentTime - cached.storedAt < cached.ttlMs) {
      return cached.value;
    }
    if (inFlight) return inFlight;
    inFlight = Promise.resolve()
      .then(loader)
      .then((value) => {
        const resolvedTtlMs =
          typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
        cached = {
          storedAt: now(),
          ttlMs: parsePositiveInteger(resolvedTtlMs, 1),
          value,
        };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
}
