// How the site signs in to the Claude API. On Cloud Run it can use Workload
// Identity Federation: a Google-signed identity token of the service account is
// exchanged for a short-lived Claude token, so there is no key that expires.
// ANTHROPIC_API_KEY stays as the fallback.
// https://platform.claude.com/docs/en/manage-claude/wif-providers/gcp

const AUDIENCE = "https://api.anthropic.com";
const TOKEN_URL = `${AUDIENCE}/v1/oauth/token`;
const IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity" +
  `?audience=${AUDIENCE}&format=full`;
const TIMEOUT_MS = 5_000;
// The token is renewed this long before it expires.
const RENEW_EARLY_MS = 60_000;
// After a failed exchange the key is used for this long before the next try.
const RETRY_AFTER_MS = 60_000;

// The identifiers from the Claude Console. They are not secrets.
export const CLAUDE_FEDERATION_DEFAULTS = Object.freeze({
  ANTHROPIC_FEDERATION_RULE_ID: "fdrl_01CooVVwaJ3CprkuqoCB23mL",
  ANTHROPIC_ORGANIZATION_ID: "6a7c7ea5-aa8e-4552-892e-4d839fbec04a",
  ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_013vV8zRsSPwFmBpyXqk9StT",
  ANTHROPIC_WORKSPACE_ID: "wrkspc_01DykWeo6jiCjgyTC7hMXPWw",
});

let cached = null;
let failedUntil = 0;

export function resetClaudeAuthCache() {
  cached = null;
  failedUntil = 0;
}

export function claudeFederationConfig(env = process.env, defaults = CLAUDE_FEDERATION_DEFAULTS) {
  // Only Cloud Run has the Google identity the rule in the Console trusts.
  if (!env.K_SERVICE) return null;
  const read = (name) => String(env[name] || defaults[name] || "").trim();
  const config = {
    federation_rule_id: read("ANTHROPIC_FEDERATION_RULE_ID"),
    organization_id: read("ANTHROPIC_ORGANIZATION_ID"),
    service_account_id: read("ANTHROPIC_SERVICE_ACCOUNT_ID"),
  };
  if (Object.values(config).some((value) => !value)) return null;
  const workspace = read("ANTHROPIC_WORKSPACE_ID");
  return workspace ? { ...config, workspace_id: workspace } : config;
}

export function hasClaudeAccess(env = process.env) {
  return Boolean(env.ANTHROPIC_API_KEY || claudeFederationConfig(env));
}

async function fetchIdentityToken(fetchImpl) {
  const response = await fetchImpl(IDENTITY_URL, {
    headers: { "Metadata-Flavor": "Google" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`identity token ${response.status}`);
  return (await response.text()).trim();
}

async function exchange(config, fetchImpl, now) {
  const assertion = await fetchIdentityToken(fetchImpl);
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion, ...config }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`token exchange ${response.status}`);
  const data = await response.json();
  if (!data?.access_token) throw new Error("token exchange without a token");
  return { token: data.access_token, expiresAt: now() + (Number(data.expires_in) || 0) * 1000 };
}

// The sign-in headers for one request to the Claude API.
export async function claudeAuthHeaders({
  apiKey,
  env = process.env,
  fetchImpl = fetch,
  now = Date.now,
  defaults = CLAUDE_FEDERATION_DEFAULTS,
} = {}) {
  const config = claudeFederationConfig(env, defaults);
  if (!config) return { "x-api-key": apiKey };
  if (cached && cached.expiresAt - RENEW_EARLY_MS > now()) return { authorization: `Bearer ${cached.token}` };
  if (apiKey && failedUntil > now()) return { "x-api-key": apiKey };
  try {
    cached = await exchange(config, fetchImpl, now);
    return { authorization: `Bearer ${cached.token}` };
  } catch (error) {
    failedUntil = now() + RETRY_AFTER_MS;
    // The message is our own text with a status: no token and no key.
    console.error(`[Claude federation] ${String(error?.message || "error").slice(0, 120)}`);
    if (apiKey) return { "x-api-key": apiKey };
    throw error;
  }
}

// The service account the Console rule has to trust: its address and numeric
// id, read from the identity token. Shown only to the owner, until the
// identifiers are filled in. Never returns the token itself.
export async function describeClaudeIdentity({ env = process.env, fetchImpl = fetch, defaults = CLAUDE_FEDERATION_DEFAULTS } = {}) {
  if (!env.K_SERVICE || claudeFederationConfig(env, defaults)) return null;
  try {
    const token = await fetchIdentityToken(fetchImpl);
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return claims?.email && claims?.sub ? { email: String(claims.email), sub: String(claims.sub) } : null;
  } catch {
    return null;
  }
}
