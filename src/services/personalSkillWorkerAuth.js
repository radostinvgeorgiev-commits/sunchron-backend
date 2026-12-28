import { OAuth2Client } from "google-auth-library";

// Explicit operator configuration only; never infer identity/audience from
// the request Host, body, Scheduler headers, or an unverified JWT.
export function personalSkillWorkerOidcConfig(env = process.env) {
  const audience = env.PERSONAL_SKILL_WORKER_OIDC_AUDIENCE;
  const subject = env.PERSONAL_SKILL_WORKER_OIDC_SUBJECT;
  if (typeof audience !== "string" || audience.length > 512 ||
      typeof subject !== "string" || !/^\d{10,30}$/u.test(subject)) return null;
  try {
    const target = new URL(audience);
    if (target.protocol !== "https:" || target.username || target.password ||
        target.search || target.hash || /\s/u.test(audience)) return null;
  } catch {
    return null;
  }
  return Object.freeze({ audience, subject });
}

const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const ID_TOKEN = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/iu;

// The library checks Google's signature, issuer, expiration and audience.
// The exact trusted service-account subject and stricter expiry are enforced
// here as well. This verifier is for the due worker only, not a user login.
export function createPersonalSkillWorkerOidcVerifier({
  env = process.env,
  verifyIdToken,
  now = () => Date.now(),
} = {}) {
  const config = personalSkillWorkerOidcConfig(env);
  if (!config) return async () => false;
  const client = verifyIdToken ? null : new OAuth2Client();
  const verify = verifyIdToken ?? ((options) => client.verifyIdToken(options));
  return async (authorization) => {
    if (typeof authorization !== "string" || authorization.length > 8192) return false;
    const match = ID_TOKEN.exec(authorization);
    if (!match) return false;
    try {
      const ticket = await verify({ idToken: match[1], audience: config.audience });
      const claims = ticket?.getPayload?.();
      const seconds = Math.floor(now() / 1000);
      return Boolean(claims && ISSUERS.has(claims.iss) &&
        claims.aud === config.audience && claims.sub === config.subject &&
        claims.email_verified === true &&
        typeof claims.email === "string" && claims.email.length <= 254 &&
        /^[^@\s]+@(?:[^.@\s]+\.)*gserviceaccount\.com$/u.test(claims.email) &&
        Number.isSafeInteger(claims.exp) && claims.exp > seconds);
    } catch {
      // Signature, cert fetch, expired or malformed token: deny. Do not log
      // the credential, decoded claims or raw provider errors.
      return false;
    }
  };
}
