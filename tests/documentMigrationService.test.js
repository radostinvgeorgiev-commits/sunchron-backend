import assert from "node:assert/strict";
import test from "node:test";

import {
  documentChecksum,
  parseMigrationLine,
  verifyDocumentMigration,
} from "../src/services/documentMigrationService.js";

function memoryStore() {
  const rows = new Map();
  const key = (collection, id) => `${collection}/${id}`;
  return {
    async get(collection, id) {
      const data = rows.get(key(collection, id));
      return data === undefined ? null : { data: structuredClone(data) };
    },
    async set(collection, id, data, options = {}) {
      if (options.createOnly && rows.has(key(collection, id))) {
        throw Object.assign(new Error("exists"), { code: "ALREADY_EXISTS" });
      }
      rows.set(key(collection, id), structuredClone(data));
    },
  };
}

test("migration JSON uses stable checksums and rejects malformed rows", () => {
  const row = parseMigrationLine(
    JSON.stringify({
      collection: "profiles",
      id: "user-1",
      data: { b: 2, a: 1 },
    }),
    1,
  );
  assert.equal(row.checksum, documentChecksum({ a: 1, b: 2 }));
  assert.throws(
    () => parseMigrationLine('{"collection":"profiles"}', 2),
    /collection, id и data/u,
  );
  assert.throws(
    () =>
      parseMigrationLine(
        '{"collection":"profiles","id":"x","data":{},"checksum":"bad"}',
        3,
      ),
    /source checksum/u,
  );
});

test("dry-run finds missing and mismatched target records without writing", async () => {
  const target = memoryStore();
  await target.set("profiles", "same", { value: 1 });
  await target.set("profiles", "different", { value: "old" });
  const rows = [
    parseMigrationLine('{"collection":"profiles","id":"same","data":{"value":1}}', 1),
    parseMigrationLine('{"collection":"profiles","id":"missing","data":{"value":2}}', 2),
    parseMigrationLine('{"collection":"profiles","id":"different","data":{"value":"new"}}', 3),
  ];
  const report = await verifyDocumentMigration({
    rows,
    targetStore: target,
  });
  assert.equal(report.imported, 0);
  assert.equal(report.identical, 1);
  assert.equal(report.missing, 1);
  assert.equal(report.mismatched, 1);
  assert.equal((await target.get("profiles", "missing")), null);
});

test("apply mode is create-only and idempotent on an identical rerun", async () => {
  const target = memoryStore();
  const rows = [
    parseMigrationLine(
      '{"collection":"tasks","id":"task-1","data":{"owner":"user-1","status":"queued"}}',
      1,
    ),
  ];
  const first = await verifyDocumentMigration({
    rows,
    targetStore: target,
    apply: true,
  });
  const second = await verifyDocumentMigration({
    rows,
    targetStore: target,
    apply: true,
  });
  assert.equal(first.imported, 1);
  assert.equal(second.imported, 0);
  assert.equal(second.identical, 1);
});
