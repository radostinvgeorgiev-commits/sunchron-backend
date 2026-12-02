const AUTH_BACKENDS = new Set(["identity-platform", "entra-external-id"]);

export function resolveAuthBackend(env = process.env) {
  const requested = String(env.AUTH_BACKEND || "identity-platform")
    .trim()
    .toLowerCase();
  return AUTH_BACKENDS.has(requested) ? requested : null;
}

export function resolveIdentityPlatformProjectId(env = process.env) {
  return String(
    env.IDENTITY_PLATFORM_PROJECT_ID ||
      env.GOOGLE_CLOUD_PROJECT ||
      env.GCLOUD_PROJECT ||
      env.GCP_PROJECT_ID ||
      "",
  ).trim();
}

export function resolveIdentityPlatformApiKey(env = process.env) {
  return String(env.IDENTITY_PLATFORM_API_KEY || "").trim();
}

export function isIdentityPlatformConfigured(env = process.env) {
  return (
    /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/u.test(
      resolveIdentityPlatformProjectId(env),
    ) && /^[A-Za-z0-9_-]{20,200}$/u.test(resolveIdentityPlatformApiKey(env))
  );
}

export function resolveEntraExternalAuthority(env = process.env) {
  return String(
    env.ENTRA_EXTERNAL_AUTHORITY || env.ENTRA_EXTERNAL_ID_AUTHORITY || "",
  )
    .trim()
    .replace(/\/+$/u, "");
}

export function resolveEntraExternalClientId(env = process.env) {
  return String(
    env.ENTRA_EXTERNAL_CLIENT_ID || env.MICROSOFT_CLIENT_ID || "",
  ).trim();
}

export function isEntraExternalIdConfigured(env = process.env) {
  try {
    const authority = new URL(resolveEntraExternalAuthority(env));
    return (
      authority.protocol === "https:" &&
      Boolean(authority.hostname) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        resolveEntraExternalClientId(env),
      )
    );
  } catch {
    return false;
  }
}

export function isAuthBackendConfigured(env = process.env) {
  const backend = resolveAuthBackend(env);
  return backend === "identity-platform"
    ? isIdentityPlatformConfigured(env)
    : backend === "entra-external-id"
      ? isEntraExternalIdConfigured(env)
      : false;
}
