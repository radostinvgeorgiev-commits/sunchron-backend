// "firestore" and "cosmos" are durable stores. "local" is only an
// in-process development/test fallback and is never accepted in production.
const MEMORY_BACKENDS = new Set(["firestore", "cosmos", "local"]);

function resolveBackend(value, fallback = "firestore") {
  const requested = String(value || fallback)
    .trim()
    .toLowerCase();
  return MEMORY_BACKENDS.has(requested) ? requested : null;
}

function isProductionRuntime(env = process.env) {
  return (
    String(env.NODE_ENV || "")
      .trim()
      .toLowerCase() === "production"
  );
}

export function resolveMemoryBackend(env = process.env) {
  const fallback =
    isProductionRuntime(env) || resolveFirestoreProjectId(env)
      ? "firestore"
      : "local";
  const backend = resolveBackend(env.MEMORY_BACKEND, fallback);
  // Production never runs on the in-process store.
  return backend === "local" && isProductionRuntime(env) ? null : backend;
}

export function resolvePersistenceBackend(env = process.env) {
  const backend = resolveBackend(
    env.PERSISTENCE_BACKEND,
    resolveMemoryBackend(env),
  );
  return backend === "local" && isProductionRuntime(env) ? null : backend;
}

export function resolveFirestoreProjectId(env = process.env) {
  return String(
    env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || env.GCP_PROJECT_ID || "",
  ).trim();
}

export function resolveFirestoreDatabaseId(env = process.env) {
  return String(env.FIRESTORE_DATABASE_ID || "(default)").trim();
}

export function resolveCosmosEndpoint(env = process.env) {
  return String(env.COSMOS_DB_ENDPOINT || "").trim();
}

export function resolveCosmosDatabaseId(env = process.env) {
  return String(env.COSMOS_DB_DATABASE_ID || env.COSMOS_DATABASE_ID || "novarium")
    .trim();
}

export function resolveCosmosContainerId(env = process.env) {
  return String(env.COSMOS_DB_CONTAINER_ID || "documents").trim();
}

export function isFirestoreMemoryConfigured(env = process.env) {
  return (
    /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/u.test(resolveFirestoreProjectId(env)) &&
    /^(?:\(default\)|[a-z][a-z0-9-]{2,61}[a-z0-9])$/u.test(
      resolveFirestoreDatabaseId(env),
    )
  );
}

export function isCosmosPersistenceConfigured(env = process.env) {
  try {
    const endpoint = new URL(resolveCosmosEndpoint(env));
    const safeId = /^[A-Za-z0-9_.-]{1,255}$/u;
    return (
      endpoint.protocol === "https:" &&
      Boolean(endpoint.hostname) &&
      safeId.test(resolveCosmosDatabaseId(env)) &&
      safeId.test(resolveCosmosContainerId(env))
    );
  } catch {
    return false;
  }
}

export function isDurablePersistenceBackend(env = process.env) {
  return ["firestore", "cosmos"].includes(resolvePersistenceBackend(env));
}

// The local in-process store is never reported as configured storage.
export function isMemoryBackendConfigured(env = process.env) {
  const backend = resolveMemoryBackend(env);
  return backend === "firestore"
    ? isFirestoreMemoryConfigured(env)
    : backend === "cosmos"
      ? isCosmosPersistenceConfigured(env)
      : false;
}

export function isPersistenceBackendConfigured(env = process.env) {
  const backend = resolvePersistenceBackend(env);
  return backend === "firestore"
    ? isFirestoreMemoryConfigured(env)
    : backend === "cosmos"
      ? isCosmosPersistenceConfigured(env)
      : false;
}
