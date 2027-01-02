import { createHash } from "node:crypto";

// The closed list of live checks the server may run to accept one task. Each is
// a fixed public address of the site, read with GET: no model, no command, no
// address from a task or an agent. The owner names one at approval; its whole
// definition is part of what is approved. Adding or changing an entry is a code
// change, and the pull request that does it cannot be accepted by it.
export const PRODUCTION_ORIGIN = "https://novariumai.com";
export const SERVER_CHECK_SOURCE = "server-check";
const MAX_BODY = 32_768;

export const ACCEPTANCE_CONTRACTS = Object.freeze({
  // How an AI connector finds where to sign in to NovariumAI's MCP.
  "mcp-oauth-discovery": Object.freeze({
    version: 1,
    path: "/.well-known/oauth-protected-resource/mcp",
    // A pull request may touch only the feature itself, its tests and docs.
    scope: Object.freeze(["src/routes/mcpOAuthRouter.js", "src/services/mcpOAuthService.js"]),
    expect: Object.freeze({
      resource: `${PRODUCTION_ORIGIN}/mcp`,
      // The issuer is the origin of the server's canonical resource: one of
      // the two names of the site, and no other.
      authorizationServers: Object.freeze([PRODUCTION_ORIGIN, "https://cloudaicore.com"]),
      scope: "synchron:read",
    }),
  }),
});

export function acceptanceContract(id) {
  return Object.hasOwn(ACCEPTANCE_CONTRACTS, id) ? ACCEPTANCE_CONTRACTS[id] : null;
}

// Changes whenever anything about the contract changes; null once it is gone.
export function acceptanceContractDigest(id) {
  const contract = acceptanceContract(id);
  return contract
    ? createHash("sha256").update(JSON.stringify([id, contract])).digest("hex")
    : null;
}

// True when the pull request changes the feature and nothing outside it.
export function withinContractScope(id, files, changedFiles) {
  const contract = acceptanceContract(id);
  if (!contract || !Array.isArray(files) || !files.length || files.length !== changedFiles) return false;
  const names = files.flatMap(({ path, previousPath }) => [path, previousPath].filter(Boolean));
  return (
    names.some((name) => contract.scope.includes(name)) &&
    names.every((name) => contract.scope.includes(name) || /^(?:tests|docs)\/[^]*$/u.test(name))
  );
}

async function read(fetchImpl, path) {
  const response = await fetchImpl(`${PRODUCTION_ORIGIN}${path}`, {
    method: "GET",
    redirect: "error",
    headers: { Accept: "application/json", "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  if (response.status !== 200 || text.length > MAX_BODY) throw new Error("ACCEPTANCE_READ_REFUSED");
  return { status: response.status, text, body: JSON.parse(text) };
}

const liveCommit = async (fetchImpl) => (await read(fetchImpl, "/health")).body.commit;

// Runs one contract against the live site while it serves exactly `commitSha`,
// asked before and after. /health only says which commit answers; it accepts
// nothing. Returns { passed, reason } or { passed: true, result }.
export async function runAcceptanceContract(id, { commitSha, fetchImpl }) {
  const contract = acceptanceContract(id);
  if (!contract) return { passed: false, reason: "unknown-plan" };
  try {
    if ((await liveCommit(fetchImpl)) !== commitSha) return { passed: false, reason: "commit" };
    const { status, text, body } = await read(fetchImpl, contract.path);
    if ((await liveCommit(fetchImpl)) !== commitSha) return { passed: false, reason: "commit" };
    const { resource, authorizationServers, scope } = contract.expect;
    if (
      body.resource !== resource ||
      !Array.isArray(body.authorization_servers) ||
      body.authorization_servers.length !== 1 ||
      !authorizationServers.includes(body.authorization_servers[0]) ||
      !Array.isArray(body.scopes_supported) ||
      !body.scopes_supported.includes(scope)
    ) return { passed: false, reason: "contract" };
    return {
      passed: true,
      result: { status, commit: commitSha, bodyDigest: createHash("sha256").update(text).digest("hex") },
    };
  } catch {
    return { passed: false, reason: "unreadable" };
  }
}
