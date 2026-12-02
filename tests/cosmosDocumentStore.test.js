import assert from "node:assert/strict";
import test from "node:test";

import {
  isCosmosPersistenceConfigured,
  resolvePersistenceBackend,
} from "../src/config/memoryBackend.js";
import { createCosmosDocumentStore } from "../src/services/cosmosDocumentStore.js";

const env = {
  NODE_ENV: "production",
  PERSISTENCE_BACKEND: "cosmos",
  COSMOS_DB_ENDPOINT: "https://novarium.documents.azure.com",
  COSMOS_DB_DATABASE_ID: "novarium",
  COSMOS_DB_CONTAINER_ID: "documents",
};

function fakeCosmosClient() {
  const rows = new Map();
  let version = 0;
  const clone = (value) => structuredClone(value);
  const apply = (body) => {
    const stored = { ...clone(body), _etag: `etag-${++version}` };
    rows.set(stored.id, stored);
    return clone(stored);
  };
  const conflict = (status = 412) => {
    const error = new Error(`Cosmos ${status}`);
    error.code = status;
    throw error;
  };
  const item = (id, partitionKey) => ({
    async read() {
      const row = rows.get(id);
      if (!row || row.partition !== partitionKey) conflict(404);
      return { resource: clone(row) };
    },
    async replace(body, options = {}) {
      const row = rows.get(id);
      if (!row) conflict(404);
      if (
        options.accessCondition?.condition &&
        row._etag !== options.accessCondition.condition
      ) {
        conflict(412);
      }
      return { resource: apply(body) };
    },
    async delete(options = {}) {
      const row = rows.get(id);
      if (!row) conflict(404);
      if (
        options.accessCondition?.condition &&
        row._etag !== options.accessCondition.condition
      ) {
        conflict(412);
      }
      rows.delete(id);
      return {};
    },
  });
  const items = {
    async create(body) {
      if (rows.has(body.id)) conflict(409);
      return { resource: apply(body) };
    },
    async upsert(body) {
      return { resource: apply(body) };
    },
    async batch(operations, partitionKey) {
      const pending = clone(rows);
      const result = [];
      const get = (id) => pending.get(id);
      try {
        for (const operation of operations) {
          if (operation.operationType === "Create") {
            if (get(operation.resourceBody.id)) conflict(409);
            const stored = {
              ...operation.resourceBody,
              _etag: `etag-${++version}`,
            };
            pending.set(stored.id, stored);
            result.push({ statusCode: 201, eTag: stored._etag });
            continue;
          }
          if (operation.operationType === "Upsert") {
            const stored = {
              ...operation.resourceBody,
              _etag: `etag-${++version}`,
            };
            pending.set(stored.id, stored);
            result.push({ statusCode: 200, eTag: stored._etag });
            continue;
          }
          if (operation.operationType === "Replace") {
            const current = get(operation.id);
            if (!current) conflict(404);
            if (operation.ifMatch && current._etag !== operation.ifMatch) {
              conflict(412);
            }
            const stored = {
              ...operation.resourceBody,
              _etag: `etag-${++version}`,
            };
            pending.set(stored.id, stored);
            result.push({ statusCode: 200, eTag: stored._etag });
            continue;
          }
          if (operation.operationType === "Delete") {
            const current = get(operation.id);
            if (!current) conflict(404);
            if (operation.ifMatch && current._etag !== operation.ifMatch) {
              conflict(412);
            }
            pending.delete(operation.id);
            result.push({ statusCode: 204 });
            continue;
          }
          throw new Error("Unexpected fake Cosmos operation");
        }
        pending.forEach((value, key) => rows.set(key, clone(value)));
        for (const [key] of rows) {
          if (!pending.has(key)) rows.delete(key);
        }
      } catch (error) {
        throw error;
      }
      assert.equal(partitionKey, "novarium");
      return { result };
    },
    query(querySpec, options) {
      return {
        async fetchAll() {
          return {
            resources: [...rows.values()]
              .filter((row) => {
                if (row.partition !== options.partitionKey) return false;
                const collection = querySpec.parameters.find(
                  (item) => item.name === "@collection",
                )?.value;
                if (row.collection !== collection) return false;
                const field = querySpec.query.match(
                  /c\.data\["([^"]+)"\]\s*=\s*@filter0/u,
                )?.[1];
                const expected = querySpec.parameters.find(
                  (item) => item.name === "@filter0",
                )?.value;
                return !field || row.data[field] === expected;
              })
              .map(clone),
          };
        },
      };
    },
  };
  return {
    rows,
    client: {
      database: () => ({
        container: () => ({ items, item }),
      }),
    },
  };
}

test("Cosmos is an explicit, configured durable backend in production", () => {
  assert.equal(resolvePersistenceBackend(env), "cosmos");
  assert.equal(isCosmosPersistenceConfigured(env), true);
  assert.equal(isCosmosPersistenceConfigured({ ...env, COSMOS_DB_ENDPOINT: "" }), false);
});

test("Cosmos store preserves get/set metadata and CAS preconditions", async () => {
  const fake = fakeCosmosClient();
  const store = createCosmosDocumentStore({
    env,
    client: fake.client,
    now: () => 123,
  });
  await store.set("accounts", "alice", { name: "Alice" }, { createOnly: true });
  const first = await store.get("accounts", "alice", {
    includeMetadata: true,
  });
  assert.deepEqual(first.data, { name: "Alice" });
  assert.match(first.updateTime, /^etag-/u);

  await store.set(
    "accounts",
    "alice",
    { name: "Алиса" },
    { updateTime: first.updateTime },
  );
  await assert.rejects(
    store.set(
      "accounts",
      "alice",
      { name: "stale" },
      { updateTime: first.updateTime },
    ),
    { code: "COSMOS_CONFLICT", upstreamStatus: 412 },
  );
  assert.equal((await store.get("accounts", "alice")).data.name, "Алиса");
});

test("Cosmos commits related writes atomically in the configured logical partition", async () => {
  const fake = fakeCosmosClient();
  const store = createCosmosDocumentStore({ env, client: fake.client });
  await store.set("accounts", "alice", { remaining: 10 }, { createOnly: true });
  await store.set("ledger", "month", { used: 0 }, { createOnly: true });
  const [account, ledger] = await Promise.all([
    store.get("accounts", "alice", { includeMetadata: true }),
    store.get("ledger", "month", { includeMetadata: true }),
  ]);

  await store.commitOperations([
    {
      type: "set",
      collection: "accounts",
      id: "alice",
      data: { remaining: 9 },
      updateTime: account.updateTime,
    },
    {
      type: "set",
      collection: "ledger",
      id: "month",
      data: { used: 1 },
      updateTime: ledger.updateTime,
    },
  ]);
  assert.equal((await store.get("accounts", "alice")).data.remaining, 9);
  assert.equal((await store.get("ledger", "month")).data.used, 1);
});

test("Cosmos queries stay collection and partition scoped", async () => {
  const fake = fakeCosmosClient();
  const store = createCosmosDocumentStore({ env, client: fake.client });
  await store.set("grants", "one", { subject: "alice", state: "active" });
  await store.set("grants", "two", { subject: "bob", state: "active" });

  const rows = await store.queryEqual("grants", "subject", "alice");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].data, { subject: "alice", state: "active" });
});
