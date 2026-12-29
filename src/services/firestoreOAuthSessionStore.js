import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const SESSION_PROVIDERS = Object.freeze({
  github: Object.freeze({
    collectionEnv: "FIRESTORE_GITHUB_SESSION_COLLECTION",
    defaultCollection: "synchron-github-sessions-v1",
  }),
  google: Object.freeze({
    collectionEnv: "FIRESTORE_GOOGLE_SESSION_COLLECTION",
    defaultCollection: "synchron-google-sessions-v1",
  }),
});
const MAX_SESSION_SCAN_DOCUMENTS = 1_000;

function isMissingSessionIndexError(error) {
  return (
    error?.code === "FIRESTORE_UNAVAILABLE" &&
    ["FAILED_PRECONDITION", "FAILED_PRECONDITION_ERROR"].includes(
      String(error.upstreamErrorStatus || "")
        .trim()
        .toUpperCase(),
    )
  );
}

function configurationError(message) {
  const error = new Error(message);
  error.code = "OAUTH_SESSION_STORAGE_UNAVAILABLE";
  error.status = 503;
  return error;
}

function resolveProvider(value) {
  const provider = String(value || "")
    .trim()
    .toLowerCase();
  if (!Object.hasOwn(SESSION_PROVIDERS, provider)) {
    throw configurationError("Невалиден Firestore OAuth session provider.");
  }
  return provider;
}

function resolveCollection(env, provider) {
  const configuration = SESSION_PROVIDERS[provider];
  const collection = String(
    env[configuration.collectionEnv] || configuration.defaultCollection,
  ).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(collection)) {
    throw configurationError("Невалидна Firestore OAuth session collection.");
  }
  return collection;
}

function unwrapSession(document, provider) {
  if (!document?.data || document.data.firestoreProvider !== provider) {
    return null;
  }
  const { firestoreProvider: _provider, ...payload } = document.data;
  return { id: document.id, payload };
}

export function createFirestoreOAuthSessionStore({
  provider: providerValue,
  env = process.env,
  documentStore,
  fetchImpl = globalThis.fetch,
} = {}) {
  const provider = resolveProvider(providerValue);
  const collection = resolveCollection(env, provider);
  const store =
    documentStore || createFirestoreDocumentStore({ env, fetchImpl });

  return Object.freeze({
    backend: "firestore",
    provider,
    collection,
    async get(id) {
      return (
        unwrapSession(await store.get(collection, id), provider)?.payload ||
        null
      );
    },
    async getConsentState(accountKey) {
      if (provider !== "google" || !/^[0-9a-f]{32}$/u.test(accountKey))
        throw configurationError("Invalid OAuth consent account.");
      const row = await store.get(collection, `consent.${accountKey}`, { includeMetadata: true });
      if (!row) return null;
      if (row.data?.firestoreProvider !== "google-consent-fence" || !row.updateTime ||
          !row.data.entries || typeof row.data.entries !== "object" || Array.isArray(row.data.entries))
        throw configurationError("Invalid OAuth consent state.");
      return { entries: row.data.entries, updateTime: row.updateTime, ...(row.data.connectorChoice !== undefined ? { connectorChoice: row.data.connectorChoice } : {}) };
    },
    updateConsentState(accountKey, entries, stateVersion, connectorChoice) {
      if (provider !== "google" || !/^[0-9a-f]{32}$/u.test(accountKey) || !stateVersion)
        throw configurationError("Invalid OAuth consent account.");
      return store.set(collection, `consent.${accountKey}`, {
        firestoreProvider: "google-consent-fence", entries, ...(connectorChoice !== undefined ? { connectorChoice } : {}),
      }, { updateTime: stateVersion });
    },
    // The new encrypted main grant and its authoritative consent fence
    // become visible together. A concurrent change of an earlier grant or
    // the fence aborts the whole write rather than reviving a credential.
    createConsentSession(id, payload, { accountKey, entries, stateVersion, previousId, previousVersion, connectorChoice } = {}) {
      const operations = [{
        type: "set", collection, id, data: { ...payload, firestoreProvider: provider }, createOnly: true,
      }];
      if (previousId && previousVersion) operations.push({
        type: "verify", collection, id: previousId, updateTime: previousVersion,
      });
      if (entries) operations.push({
        type: "set", collection, id: `consent.${accountKey}`,
        data: { firestoreProvider: "google-consent-fence", entries, ...(connectorChoice !== undefined ? { connectorChoice } : {}) },
        ...(stateVersion ? { updateTime: stateVersion } : { createOnly: true }),
      });
      return store.commitOperations(operations);
    },
    setConnectorChoice(accountKey, entries, connectorChoice, stateVersion, candidate) {
      if (provider !== "google" || !/^[0-9a-f]{32}$/u.test(accountKey))
        throw configurationError("Invalid OAuth connector account.");
      const operations = [{
        type: "set", collection, id: `consent.${accountKey}`,
        data: { firestoreProvider: "google-consent-fence", entries, connectorChoice },
        ...(stateVersion ? { updateTime: stateVersion } : { createOnly: true }),
      }];
      if (candidate) {
        if (!candidate.id || !candidate.updateTime) throw configurationError("Missing selected grant version.");
        operations.push({ type: "verify", collection, id: candidate.id, updateTime: candidate.updateTime });
      }
      return store.commitOperations(operations);
    },
    linkVersions(id, payload, updateTime, linkedId, linkedVersion) {
      return store.commitOperations([
        { type: "set", collection, id, data: { ...payload, firestoreProvider: provider }, updateTime },
        { type: "verify", collection, id: linkedId, updateTime: linkedVersion },
      ]);
    },
    unlinkVersions(id, payload, updateTime, linkedId, linkedVersion) {
      const operations = [{
        type: "set", collection, id, data: { ...payload, firestoreProvider: provider }, updateTime,
      }];
      if (linkedId && linkedVersion) operations.push({
        type: "delete", collection, id: linkedId, updateTime: linkedVersion,
      });
      return store.commitOperations(operations);
    },
    async getVersion(id, { strict = false } = {}) {
      const row = await store.get(collection, id, { includeMetadata: true });
      const decoded = unwrapSession(row, provider);
      if (strict && row && (!decoded || !row.updateTime)) throw configurationError("OAuth session version cannot be verified.");
      return decoded && row.updateTime ? { payload: decoded.payload, updateTime: row.updateTime } : null;
    },
    set(id, payload, options = {}) {
      return store.set(collection, id, {
        ...payload,
        firestoreProvider: provider,
      }, options);
    },
    deleteVersion(id, updateTime) {
      return store.delete(collection, id, { updateTime });
    },
    delete(id) {
      return store.delete(collection, id);
    },
    async listLatest(limit = 100) {
      const safeLimit = Math.min(Math.max(Number(limit) || 1, 1), 1_000);
      let documents;
      try {
        documents = await store.query(collection, {
          filters: [{ field: "firestoreProvider", value: provider }],
          orderBy: { field: "updatedAt", direction: "DESCENDING" },
          limit: safeLimit,
        });
      } catch (error) {
        if (!isMissingSessionIndexError(error)) throw error;

        // OAuth sessions remain readable while the preferred composite index
        // is being built or is missing. A range on updatedAt ordered by
        // updatedAt uses the automatic single-field index, so the newest
        // sessions still come first (an unordered read returns them by random
        // id). The provider is checked below.
        documents = await store.query(collection, {
          filters: [{ field: "updatedAt", op: "GREATER_THAN", value: "" }],
          orderBy: { field: "updatedAt", direction: "DESCENDING" },
          limit: MAX_SESSION_SCAN_DOCUMENTS,
        });
      }
      return documents
        .map((document) => unwrapSession(document, provider))
        .filter(Boolean)
        .sort((left, right) =>
          String(right.payload.updatedAt || "").localeCompare(
            String(left.payload.updatedAt || ""),
          ),
        )
        .slice(0, safeLimit);
    },
    // Indexed, tenant-scoped discovery. Filtered documents still require
    // decryption and owner validation; the index value is not authorization.
    async listForAccount(accountKey, limit = 100) {
      if (provider !== "google" || !/^[0-9a-f]{32}$/u.test(accountKey))
        throw configurationError("Invalid OAuth session account.");
      const safeLimit = Math.min(Math.max(Number(limit) || 1, 1), 1000);
      // Equality plus document name uses the automatic single-field index.
      const documents = await store.query(collection, {
        filters: [{ field: "accountKey", value: accountKey }],
        orderBy: { field: "__name__", direction: "ASCENDING" },
        limit: safeLimit,
      });
      return {
        rows: documents.map((document) => unwrapSession(document, provider)).filter(Boolean)
          .sort((left, right) => String(right.payload.updatedAt || "").localeCompare(String(left.payload.updatedAt || ""))),
        complete: documents.length < safeLimit,
      };
    },
    // Every stored session of this provider, read a page at a time in id
    // order, for work that must see them all (a person's disconnect, never a
    // normal request). `visit` gets each one before the next page is read.
    // An equality ordered by id needs only the automatic single-field index.
    async forEachSession(visit) {
      let startAfterId;
      for (;;) {
        const documents = await store.query(collection, {
          filters: [{ field: "firestoreProvider", value: provider }],
          orderBy: { field: "__name__", direction: "ASCENDING" },
          startAfterId,
          limit: MAX_SESSION_SCAN_DOCUMENTS,
        });
        for (const document of documents) {
          const session = unwrapSession(document, provider);
          if (session) await visit(session);
        }
        if (documents.length < MAX_SESSION_SCAN_DOCUMENTS) return;
        const nextCursor = documents.at(-1)?.id;
        if (!nextCursor || nextCursor === startAfterId) {
          throw configurationError(
            "Firestore OAuth сесиите не се прочетоха докрай.",
          );
        }
        startAfterId = nextCursor;
      }
    },
  });
}
