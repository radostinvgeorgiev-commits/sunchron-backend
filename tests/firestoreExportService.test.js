import assert from "node:assert/strict";
import test from "node:test";

import {
  exportFirestoreDocuments,
} from "../src/services/firestoreExportService.js";

test("read-only Firestore export paginates and emits checksummed documents", async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url: String(url), options });
    const parsed = new URL(url);
    const token = parsed.searchParams.get("pageToken");
    return new Response(
      JSON.stringify(
        token
          ? {
              documents: [
                {
                  name:
                    "projects/demo/databases/(default)/documents/profiles/user-2",
                  fields: { name: { stringValue: "Second" } },
                },
              ],
            }
          : {
              documents: [
                {
                  name:
                    "projects/demo/databases/(default)/documents/profiles/user-1",
                  fields: { name: { stringValue: "First" } },
                },
              ],
              nextPageToken: "next",
            },
      ),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  const rows = [];
  const report = await exportFirestoreDocuments({
    env: {
      GOOGLE_CLOUD_PROJECT: "demo-project",
      FIRESTORE_DATABASE_ID: "(default)",
    },
    collections: ["profiles"],
    fetchImpl,
    tokenProvider: async () => "read-only-token",
    onDocument: async (row) => rows.push(row),
  });
  assert.equal(report.documents, 2);
  assert.equal(report.perCollection.profiles, 2);
  assert.deepEqual(
    rows.map(({ id, data }) => ({ id, data })),
    [
      { id: "user-1", data: { name: "First" } },
      { id: "user-2", data: { name: "Second" } },
    ],
  );
  assert.ok(rows.every((row) => /^[a-f0-9]{64}$/u.test(row.checksum)));
  assert.equal(seen.length, 2);
  assert.ok(seen.every((call) => call.options.headers.Authorization === "Bearer read-only-token"));
});

test("Firestore export refuses a missing source project before auth", async () => {
  let fetched = false;
  await assert.rejects(
    exportFirestoreDocuments({
      env: {},
      collections: ["profiles"],
      fetchImpl: async () => {
        fetched = true;
      },
    }),
    /GOOGLE_CLOUD_PROJECT/u,
  );
  assert.equal(fetched, false);
});
