import assert from "node:assert/strict";
import test from "node:test";

import { inspectStorageBackups } from "../src/services/storageHealthService.js";
import {
  createStorageBackupsHandler,
  resolveStorageBackupCacheTtlMs,
} from "../src/routes/health.js";

const ENV = {
  GOOGLE_CLOUD_PROJECT: "novarium-test-1",
  FIRESTORE_DATABASE_ID: "(default)",
};
const DATABASE = "projects/novarium-test-1/databases/(default)";
const NOW = new Date("2026-12-05T08:00:00.000Z");

function adminApi({
  schedules = [],
  backups = [],
  status = 200,
  database = {},
} = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({
      url,
      method: options.method,
      authorization: options.headers.Authorization,
    });
    const body = url.includes("/backupSchedules")
      ? { backupSchedules: schedules }
      : url.includes("/backups")
        ? { backups }
        : { name: DATABASE, ...database };
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  };
  return { calls, fetchImpl };
}

function inspect(api, extra = {}) {
  return inspectStorageBackups({
    env: ENV,
    fetchImpl: api.fetchImpl,
    loadAuthorization: async () => "Bearer test-token",
    now: () => NOW,
    ...extra,
  });
}

const DAILY = [
  {
    name: `${DATABASE}/backupSchedules/a`,
    dailyRecurrence: {},
    retention: "604800s",
    createTime: "2026-11-01T10:00:00Z",
  },
];

test("a daily schedule with a backup from last night is verified, read-only", async () => {
  const api = adminApi({
    schedules: DAILY,
    backups: [
      {
        database: DATABASE,
        state: "READY",
        snapshotTime: "2026-12-04T02:00:00Z",
      },
      {
        database: DATABASE,
        state: "READY",
        snapshotTime: "2026-12-05T02:00:00Z",
      },
      {
        database: DATABASE,
        state: "CREATING",
        snapshotTime: "2026-12-05T07:00:00Z",
      },
    ],
  });
  const report = await inspect(api);
  assert.equal(report.status, "verified");
  assert.equal(
    report.checks.firestore.latestBackupAt,
    "2026-12-05T02:00:00.000Z",
  );
  assert.equal(report.checks.firestore.recurrence, "daily");
  assert.equal(report.checks.firestore.restoreTested, false);
  assert.equal(report.checks.firestore.provesRestore, false);
  assert.ok(api.calls.every((call) => call.method === "GET"));
  assert.deepEqual(api.calls.map((call) => call.url).sort(), [
    "https://firestore.googleapis.com/v1/projects/novarium-test-1/databases/(default)",
    "https://firestore.googleapis.com/v1/projects/novarium-test-1/databases/(default)/backupSchedules",
    "https://firestore.googleapis.com/v1/projects/novarium-test-1/locations/-/backups",
  ]);
});

test("a backup older than its schedule allows is stale", async () => {
  const report = await inspect(
    adminApi({
      schedules: DAILY,
      backups: [
        {
          database: DATABASE,
          state: "READY",
          snapshotTime: "2026-12-03T02:00:00Z",
        },
      ],
    }),
  );
  assert.equal(report.status, "unverified");
  assert.equal(report.checks.firestore.errorCode, "FIRESTORE_BACKUP_STALE");
});

test("a weekly schedule allows a backup up to eight days old", async () => {
  const report = await inspect(
    adminApi({
      schedules: [{ weeklyRecurrence: { day: "SUNDAY" } }],
      backups: [
        {
          database: DATABASE,
          state: "READY",
          snapshotTime: "2026-11-29T02:00:00Z",
        },
      ],
    }),
  );
  assert.equal(report.status, "verified");
});

test("no schedule, or backups of another database only, is not verified", async () => {
  const noSchedule = await inspect(
    adminApi({
      backups: [
        {
          database: DATABASE,
          state: "READY",
          snapshotTime: "2026-12-05T02:00:00Z",
        },
      ],
    }),
  );
  assert.equal(
    noSchedule.checks.firestore.errorCode,
    "FIRESTORE_BACKUP_SCHEDULE_MISSING",
  );

  const otherDatabase = await inspect(
    adminApi({
      schedules: DAILY,
      backups: [
        {
          database: "projects/novarium-test-1/databases/other",
          state: "READY",
          snapshotTime: "2026-12-05T02:00:00Z",
        },
      ],
    }),
  );
  assert.equal(
    otherDatabase.checks.firestore.errorCode,
    "FIRESTORE_BACKUP_NOT_FOUND",
  );
});

test("a runtime without read access says so instead of failing silently", async () => {
  const report = await inspect(adminApi({ status: 403 }));
  assert.equal(report.status, "unverified");
  assert.equal(
    report.checks.firestore.errorCode,
    "FIRESTORE_BACKUP_PERMISSION_DENIED",
  );
  assert.doesNotMatch(JSON.stringify(report), /test-token/u);
});

test("without a Firestore project the check is not attempted", async () => {
  const api = adminApi();
  const report = await inspect(api, { env: {} });
  assert.equal(
    report.checks.firestore.errorCode,
    "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
  );
  assert.equal(api.calls.length, 0);
});

function call(handler) {
  const response = {};
  const res = {
    setHeader() {},
    status(code) {
      response.status = code;
      return this;
    },
    json(body) {
      response.body = body;
      return this;
    },
  };
  return handler({}, res).then(() => response);
}

test("/health/backups answers 200 only for a verified backup and never claims a restore", async () => {
  const verified = await call(
    createStorageBackupsHandler({
      loadStatus: () =>
        inspect(
          adminApi({
            schedules: DAILY,
            backups: [
              {
                database: DATABASE,
                state: "READY",
                snapshotTime: "2026-12-05T02:00:00Z",
              },
            ],
          }),
        ),
    }),
  );
  assert.equal(verified.status, 200);
  assert.equal(verified.body.checks.firestore.errorCode, null);
  assert.equal(
    verified.body.checks.firestore.latestBackupAt,
    "2026-12-05T02:00:00.000Z",
  );
  assert.equal(verified.body.checks.firestore.provesRestore, false);

  const denied = await call(
    createStorageBackupsHandler({
      loadStatus: () => inspect(adminApi({ status: 403 })),
    }),
  );
  assert.equal(denied.status, 503);
  assert.equal(
    denied.body.checks.firestore.errorCode,
    "FIRESTORE_BACKUP_PERMISSION_DENIED",
  );

  // A report that says verified at the top but not for Firestore stays unverified.
  const mixed = await call(
    createStorageBackupsHandler({
      loadStatus: async () => ({
        status: "verified",
        checks: { firestore: { status: "unverified" } },
      }),
    }),
  );
  assert.equal(mixed.status, 503);
});

test("a verified backup is cached for ten minutes, anything else briefly", () => {
  assert.equal(resolveStorageBackupCacheTtlMs({ status: "verified" }), 600_000);
  assert.equal(
    resolveStorageBackupCacheTtlMs({ status: "unverified" }),
    15_000,
  );
});

test("a schedule turned on today, before its first backup, is scheduled, not an error", async () => {
  const api = adminApi({
    schedules: [
      {
        dailyRecurrence: {},
        retention: "604800s",
        createTime: "2026-12-04T22:30:00Z",
      },
    ],
    database: {
      pointInTimeRecoveryEnablement: "POINT_IN_TIME_RECOVERY_ENABLED",
    },
  });
  const report = await inspect(api);
  assert.equal(report.status, "scheduled");
  assert.equal(report.checks.firestore.firstBackupPending, true);
  assert.equal(report.checks.firestore.errorCode, null);
  assert.equal(report.checks.firestore.retentionDays, 7);
  assert.equal(report.checks.firestore.pointInTimeRecovery, true);

  const answer = await call(
    createStorageBackupsHandler({ loadStatus: () => inspect(api) }),
  );
  assert.equal(answer.status, 200);
  assert.equal(answer.body.status, "scheduled");
  assert.equal(answer.body.checks.firestore.firstBackupPending, true);
  assert.equal(answer.body.checks.firestore.provesRestore, false);
  assert.equal(
    resolveStorageBackupCacheTtlMs({ status: "scheduled" }),
    600_000,
  );
});

test("an old schedule that never made a backup is not verified", async () => {
  const report = await inspect(adminApi({ schedules: DAILY }));
  assert.equal(report.status, "unverified");
  assert.equal(report.checks.firestore.errorCode, "FIRESTORE_BACKUP_NOT_FOUND");
});

test("point-in-time recovery that cannot be read does not change the status", async () => {
  const api = adminApi({
    schedules: DAILY,
    backups: [
      {
        database: DATABASE,
        state: "READY",
        snapshotTime: "2026-12-05T02:00:00Z",
      },
    ],
  });
  const original = api.fetchImpl;
  api.fetchImpl = async (url, options) =>
    url.endsWith("/databases/(default)")
      ? { ok: false, status: 403, json: async () => ({}) }
      : original(url, options);
  const report = await inspect(api);
  assert.equal(report.status, "verified");
  assert.equal(report.checks.firestore.pointInTimeRecovery, null);
});
