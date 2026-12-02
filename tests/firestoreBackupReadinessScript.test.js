import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchBackupHealthReport,
  resolveBackupHealthUrl,
  verifyFirestoreBackupsReadOnly,
} from "../scripts/verifyFirestoreBackupsReadOnly.js";

test("backup readiness script resolves canonical URL and honors override", () => {
  assert.equal(
    resolveBackupHealthUrl({ env: {} }),
    "https://novariumai.com/health/backups",
  );
  assert.equal(
    resolveBackupHealthUrl({
      env: { BACKUP_HEALTH_URL: "https://example.test/health/backups" },
    }),
    "https://example.test/health/backups",
  );
});

test("backup readiness script performs read-only report validation", async () => {
  const calls = [];
  const result = await verifyFirestoreBackupsReadOnly({
    url: "https://example.test/health/backups",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            status: "unverified",
            checkedAt: "2026-12-01T10:00:00.000Z",
            checks: {
              firestore: {
                readOnlyCheck: true,
                restoreTested: false,
                provesRestore: false,
                errorCode: "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
              },
            },
          };
        },
      };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.test/health/backups");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(result.verdict.ok, true);
});

test("backup readiness script fails closed on non-200 backup endpoint", async () => {
  await assert.rejects(
    () =>
      fetchBackupHealthReport("https://example.test/health/backups", {
        fetchImpl: async () => ({ ok: false, status: 503 }),
      }),
    (error) =>
      error.code === "BACKUP_READ_ONLY_VERIFICATION_FAILED" &&
      /HTTP 503/u.test(error.message),
  );
});
