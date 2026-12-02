import { createHash } from "node:crypto";
import { BulkOperationType, CosmosClient } from "@azure/cosmos";
import { DefaultAzureCredential } from "@azure/identity";
import {
  isCosmosPersistenceConfigured,
  resolveCosmosContainerId,
  resolveCosmosDatabaseId,
  resolveCosmosEndpoint,
  resolvePersistenceBackend,
} from "../config/memoryBackend.js";
import { getLocalDocumentStore } from "./localDocumentStore.js";

const DEFAULT_PARTITION_KEY = "novarium";
const MAX_BATCH_OPERATIONS = 100;
const FILTER_OPERATORS = new Map([
  ["EQUAL", "="],
  ["LESS_THAN", "<"],
  ["LESS_THAN_OR_EQUAL", "<="],
  ["GREATER_THAN", ">"],
  ["GREATER_THAN_OR_EQUAL", ">="],
]);

function configurationError(message, code = "COSMOS_NOT_CONFIGURED") {
  const error = new Error(message);
  error.code = code;
  error.status = 503;
  return error;
}

function normalizeError(error) {
  if (error?.code === "COSMOS_NOT_CONFIGURED") return error;
  const upstreamStatus = Number(
    error?.code || error?.statusCode || error?.status || 0,
  );
  const conflict =
    upstreamStatus === 409
      ? "ALREADY_EXISTS"
      : upstreamStatus === 412
        ? "FAILED_PRECONDITION"
        : null;
  const wrapped = new Error("Cosmos DB заявката е неуспешна.");
  wrapped.code = conflict ? "COSMOS_CONFLICT" : "COSMOS_UNAVAILABLE";
  wrapped.status = 503;
  wrapped.upstreamStatus = upstreamStatus || null;
  wrapped.upstreamErrorStatus = conflict;
  wrapped.cause = error;
  return wrapped;
}

function cleanIdentifier(value, label) {
  const safe = String(value || "").trim();
  if (!safe || !/^[A-Za-z0-9_.-]{1,255}$/u.test(safe)) {
    throw configurationError(`Невалиден ${label}.`);
  }
  return safe;
}

function cleanDocumentId(value) {
  const safe = String(value || "");
  if (!safe || safe.length > 500 || safe.includes("\0")) {
    throw configurationError("Невалиден Cosmos document ID.");
  }
  return safe;
}

function fieldPath(value) {
  const safe = String(value || "").trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/u.test(safe)) {
    throw configurationError(
      "Невалиден Cosmos query field.",
      "COSMOS_INVALID_QUERY",
    );
  }
  return safe
    .split(".")
    .map((segment) => `["${segment}"]`)
    .join("");
}

function jsonSafe(value) {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => (item === undefined ? null : item)),
  );
}

export function createCosmosDocumentStore({
  env = process.env,
  client,
  credential,
  partitionKey = env.COSMOS_DB_PARTITION_KEY || DEFAULT_PARTITION_KEY,
  now = () => Date.now(),
} = {}) {
  if (resolvePersistenceBackend(env) === "local") {
    return getLocalDocumentStore();
  }
  if (!isCosmosPersistenceConfigured(env)) {
    throw configurationError(
      "Cosmos DB endpoint, database и container не са конфигурирани.",
    );
  }

  const endpoint = resolveCosmosEndpoint(env).replace(/\/+$/u, "");
  const databaseId = cleanIdentifier(
    resolveCosmosDatabaseId(env),
    "Cosmos database ID",
  );
  const containerId = cleanIdentifier(
    resolveCosmosContainerId(env),
    "Cosmos container ID",
  );
  const logicalPartition = String(partitionKey || "").trim();
  if (!logicalPartition || logicalPartition.length > 200) {
    throw configurationError("Невалиден Cosmos partition key.");
  }
  const cosmosClient =
    client ||
    new CosmosClient({
      endpoint,
      aadCredentials:
        credential ||
        new DefaultAzureCredential(),
    });
  const container = cosmosClient
    .database(databaseId)
    .container(containerId);

  function itemId(collection, id) {
    const cleanCollection = cleanIdentifier(collection, "Cosmos collection");
    const cleanId = cleanDocumentId(id);
    return createHash("sha256")
      .update(`${cleanCollection}\0${cleanId}`)
      .digest("hex");
  }

  function resource(collection, id, data) {
    return {
      id: itemId(collection, id),
      partition: logicalPartition,
      collection: cleanIdentifier(collection, "Cosmos collection"),
      documentId: cleanDocumentId(id),
      data: jsonSafe(data),
      updatedAt: now(),
    };
  }

  function result(record, includeMetadata = false) {
    if (!record) return null;
    const value = {
      id: record.documentId,
      data: jsonSafe(record.data ?? {}),
    };
    return includeMetadata
      ? {
          ...value,
          createTime: record.createdAt || null,
          updateTime: record._etag || null,
        }
      : value;
  }

  async function batch(operations) {
    if (operations.length > MAX_BATCH_OPERATIONS) {
      throw configurationError(
        "Cosmos commit надвишава лимита от 100 атомарни операции.",
        "COSMOS_WRITE_LIMIT_EXCEEDED",
      );
    }
    const batchOperations = operations.map((operation) => {
      if (operation.type === "set") {
        const body = resource(operation.collection, operation.id, operation.data);
        if (operation.createOnly) {
          return {
            operationType: BulkOperationType.Create,
            resourceBody: body,
          };
        }
        if (operation.updateTime) {
          return {
            operationType: BulkOperationType.Replace,
            id: body.id,
            resourceBody: body,
            ifMatch: operation.updateTime,
          };
        }
        return {
          operationType: BulkOperationType.Upsert,
          resourceBody: body,
        };
      }
      if (operation.type === "delete") {
        return {
          operationType: BulkOperationType.Delete,
          id: itemId(operation.collection, operation.id),
          ...(operation.updateTime ? { ifMatch: operation.updateTime } : {}),
        };
      }
      throw configurationError(
        "Непозната Cosmos write операция.",
        "COSMOS_INVALID_WRITE",
      );
    });
    try {
      const response = await container.items.batch(
        batchOperations,
        logicalPartition,
      );
      const failed = (response.result || []).find(
        (entry) => Number(entry?.statusCode) >= 400,
      );
      if (failed) {
        const error = new Error("Cosmos transactional batch failed.");
        error.code = failed.statusCode;
        throw error;
      }
      return { writeResults: response.result || [] };
    } catch (error) {
      throw normalizeError(error);
    }
  }

  async function set(collection, id, data, options = {}) {
    const body = resource(collection, id, data);
    const idValue = body.id;
    try {
      if (options.createOnly) {
        const response = await container.items.create(body);
        return result(response.resource);
      }
      if (options.updateTime) {
        const response = await container
          .item(idValue, logicalPartition)
          .replace(body, {
            accessCondition: {
              type: "IfMatch",
              condition: options.updateTime,
            },
          });
        return result(response.resource);
      }
      const response = await container.items.upsert(body);
      return result(response.resource);
    } catch (error) {
      throw normalizeError(error);
    }
  }

  return Object.freeze({
    backend: "cosmos",
    endpoint,
    databaseId,
    containerId,
    async get(collection, id, options = {}) {
      const idValue = itemId(collection, id);
      try {
        const response = await container
          .item(idValue, logicalPartition)
          .read();
        return result(response.resource, options.includeMetadata);
      } catch (error) {
        if (Number(error?.code || error?.statusCode) === 404) return null;
        throw normalizeError(error);
      }
    },
    set,
    async delete(collection, id, options = {}) {
      try {
        await container
          .item(itemId(collection, id), logicalPartition)
          .delete({
            ...(options.updateTime
              ? {
                  accessCondition: {
                    type: "IfMatch",
                    condition: options.updateTime,
                  },
                }
              : {}),
          });
        return { writeResults: [{}] };
      } catch (error) {
        if (!options.mustExist && Number(error?.code || error?.statusCode) === 404) {
          return { writeResults: [] };
        }
        throw normalizeError(error);
      }
    },
    async query(collection, options = {}) {
      const filters = Array.isArray(options.filters) ? options.filters : [];
      if (filters.length < 1) {
        throw configurationError(
          "Cosmos query изисква поне един точен филтър.",
          "COSMOS_INVALID_QUERY",
        );
      }
      const parameters = [
        { name: "@partition", value: logicalPartition },
        {
          name: "@collection",
          value: cleanIdentifier(collection, "Cosmos collection"),
        },
      ];
      const predicates = filters.map((filter, index) => {
        const operator = FILTER_OPERATORS.get(
          String(filter.op || "EQUAL").toUpperCase(),
        );
        if (!operator) {
          throw configurationError(
            "Неподдържан Cosmos query operator.",
            "COSMOS_INVALID_QUERY",
          );
        }
        const parameter = `@filter${index}`;
        parameters.push({ name: parameter, value: filter.value });
        return `c.data${fieldPath(filter.field)} ${operator} ${parameter}`;
      });
      const orderField = options.orderBy?.field
        ? ` ORDER BY c.data${fieldPath(options.orderBy.field)} ${
            String(options.orderBy.direction || "ASCENDING").toUpperCase() ===
            "DESCENDING"
              ? "DESC"
              : "ASC"
          }`
        : "";
      const limit = Math.min(Math.max(Number(options.limit) || 1, 1), 1_000);
      const query = {
        query:
          "SELECT * FROM c WHERE c.partition = @partition " +
          `AND c.collection = @collection AND ${predicates.join(" AND ")}` +
          orderField,
        parameters,
      };
      try {
        const response = await container.items
          .query(query, { maxItemCount: limit, partitionKey: logicalPartition })
          .fetchAll();
        return (response.resources || [])
          .slice(0, limit)
          .map((record) => result(record, options.includeMetadata));
      } catch (error) {
        throw normalizeError(error);
      }
    },
    queryEqual(collection, field, value, limit = 200, options = {}) {
      return this.query(collection, {
        filters: [{ field, value }],
        limit,
        orderBy: options.orderBy,
        includeMetadata: options.includeMetadata,
      });
    },
    async increment(collection, id, fields = {}) {
      const changes = Object.entries(fields).filter(
        ([field, amount]) =>
          /^[a-z][a-z0-9_]{0,39}$/u.test(field) && Number.isInteger(amount),
      );
      if (!changes.length) return { writeResults: [] };
      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await this.get(collection, id, {
          includeMetadata: true,
        });
        const data = { ...(current?.data || {}) };
        for (const [field, amount] of changes) {
          data[field] = (Number(data[field]) || 0) + amount;
        }
        try {
          await set(collection, id, data, {
            ...(current?.updateTime
              ? { updateTime: current.updateTime }
              : { createOnly: true }),
          });
          return { writeResults: [{}] };
        } catch (error) {
          if (
            attempt < 7 &&
            ["FAILED_PRECONDITION", "ALREADY_EXISTS"].includes(
              error?.upstreamErrorStatus,
            )
          ) {
            continue;
          }
          throw error;
        }
      }
      throw normalizeError(new Error("Cosmos increment conflict"));
    },
    commitOperations: batch,
  });
}
