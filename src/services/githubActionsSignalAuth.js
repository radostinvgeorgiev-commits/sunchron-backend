import { createPublicKey, verify } from "node:crypto";

// Verifies the identity token GitHub gives one job of the production smoke
// workflow on main. It says only which workflow ran for which commit; whether
// that commit passed is read from GitHub afterwards. Nothing in a request body
// is read. Off until both settings are there.
// https://docs.github.com/en/actions/reference/security/oidc
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const SIGNAL_WORKFLOW = ".github/workflows/production-smoke.yml";

const KEYS_TTL_MS = 3_600_000;
const REFETCH_MS = 60_000;
const MAX_AGE_SECONDS = 600;
const SKEW_SECONDS = 60;

export function githubSignalConfig(env = process.env) {
  const audience = String(env.GITHUB_SIGNAL_OIDC_AUDIENCE || "").trim();
  const repositoryId = String(env.GITHUB_SIGNAL_REPOSITORY_ID || "").trim();
  const repository = String(env.GITHUB_REPOSITORY || "radostinvgeorgiev-commits/sunchron-backend").trim();
  if (!/^https:\/\/[^\s]{1,300}$/u.test(audience) || !/^\d{1,20}$/u.test(repositoryId)) return null;
  return Object.freeze({ audience, repositoryId, repository });
}

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

async function json(fetchImpl, url) {
  const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("GITHUB_OIDC_KEYS_UNAVAILABLE");
  return response.json();
}

// Returns verifyToken(authorizationHeader) → the trusted claims or null.
export function createGitHubSignalVerifier({ fetchImpl = (...args) => globalThis.fetch(...args), now = Date.now } = {}) {
  let keys = new Map();
  let readAt = 0;
  async function keyFor(kid) {
    const age = now() - readAt;
    if (age > KEYS_TTL_MS || (!keys.has(kid) && age > REFETCH_MS)) {
      const discovery = await json(fetchImpl, `${GITHUB_OIDC_ISSUER}/.well-known/openid-configuration`);
      const uri = new URL(discovery.jwks_uri);
      if (discovery.issuer !== GITHUB_OIDC_ISSUER || uri.origin !== GITHUB_OIDC_ISSUER) {
        throw new Error("GITHUB_OIDC_DISCOVERY_INVALID");
      }
      const set = await json(fetchImpl, uri.href);
      keys = new Map((set.keys || []).filter((key) => key.kty === "RSA" && key.kid).map((key) => [key.kid, key]));
      readAt = now();
    }
    return keys.get(kid);
  }

  return async function verifyToken(authorization, config) {
    try {
      const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/u.exec(
        typeof authorization === "string" && authorization.length <= 8_192 ? authorization : "",
      );
      if (!config || !match) return null;
      const header = decode(match[1]);
      if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
      const jwk = await keyFor(header.kid);
      if (
        !jwk ||
        !verify("RSA-SHA256", Buffer.from(`${match[1]}.${match[2]}`), createPublicKey({ key: jwk, format: "jwk" }),
          Buffer.from(match[3], "base64url"))
      ) return null;
      const claims = decode(match[2]);
      const seconds = Math.floor(now() / 1000);
      const workflow = `${config.repository}/${SIGNAL_WORKFLOW}@refs/heads/main`;
      const exact = {
        iss: GITHUB_OIDC_ISSUER,
        aud: config.audience,
        repository: config.repository,
        repository_id: config.repositoryId,
        ref: "refs/heads/main",
        ref_type: "branch",
        // A merge to main. Scheduled and manual runs are not publications.
        event_name: "push",
        workflow_ref: workflow,
        runner_environment: "github-hosted",
      };
      if (Object.entries(exact).some(([name, value]) => claims[name] !== value)) return null;
      // GitHub documents this claim for jobs of a reusable workflow. The smoke
      // job is direct, so it may be missing; any other workflow is refused.
      if (claims.job_workflow_ref !== undefined && claims.job_workflow_ref !== workflow) return null;
      if (
        !/^[a-f0-9]{40}$/u.test(claims.sha || "") ||
        typeof claims.jti !== "string" || !claims.jti || claims.jti.length > 200 ||
        !(claims.exp > seconds) ||
        !(claims.iat <= seconds + SKEW_SECONDS) || !(claims.iat >= seconds - MAX_AGE_SECONDS) ||
        (claims.nbf !== undefined && !(claims.nbf <= seconds + SKEW_SECONDS))
      ) return null;
      return Object.freeze({ commitSha: claims.sha, jti: claims.jti });
    } catch {
      // Never say or log why: the token is a credential.
      return null;
    }
  };
}
