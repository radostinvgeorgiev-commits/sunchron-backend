import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CANONICAL_ORIGIN } from "../config/publicOrigin.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { decryptUserSession, encryptUserSession } from "./userAuthService.js";

const collection = "novarium-mobile-sign-in-v1";
const challengeFormat = /^[A-Za-z0-9_-]{43}$/u;
const verifierFormat = /^[A-Za-z0-9._~-]{43,128}$/u;
const stateFormat = /^[A-Za-z0-9_-]{32,64}$/u;
const random = () => randomBytes(32).toString("base64url");
const digest = (value) => createHash("sha256").update(value).digest("base64url");
const matches = (left, right) => timingSafeEqual(Buffer.from(left), Buffer.from(right));
export const MOBILE_CALLBACK_URL = `${CANONICAL_ORIGIN}/mobile-callback`;

export function mobileSignInEnabled(env = process.env) {
  return env.NOVARIUM_MOBILE_SIGN_IN === "on";
}

export function mobileSignInRequest(query) {
  const challenge = query?.code_challenge;
  const state = query?.state;
  if (query?.code_challenge_method !== "S256" ||
      typeof challenge !== "string" || !challengeFormat.test(challenge) ||
      typeof state !== "string" || !stateFormat.test(state)) return null;
  return { challenge, state };
}

export function createMobileSignInGrants({
  env = process.env, store = createFirestoreDocumentStore({ env }), now = Date.now,
} = {}) {
  return {
    async issue({ request, session }) {
      const code = random();
      const expiresAt = now() + 90_000;
      // The first mobile iteration uses a short access session and signs in
      // again when it expires. Never retain or deliver an upstream refresh token.
      const sealed = encryptUserSession({ ...session, refresh_token: random() }, env);
      await store.set(collection, digest(code), {
        challenge: request.challenge,
        sealed,
        expiresAt: new Date(expiresAt),
      }, { createOnly: true });
      return code;
    },
    async redeem({ code, code_verifier: verifier } = {}) {
      if (typeof code !== "string" || !challengeFormat.test(code) ||
          typeof verifier !== "string" || !verifierFormat.test(verifier)) return null;
      const id = digest(code);
      const record = await store.get(collection, id, { includeMetadata: true });
      const grant = record?.data;
      if (!record?.updateTime || typeof grant?.expiresAt !== "string" ||
          !(Date.parse(grant.expiresAt) > now()) || !challengeFormat.test(grant.challenge || "") ||
          !matches(digest(verifier), grant.challenge)) return null;
      const session = decryptUserSession(grant.sealed, env);
      const expiresIn = Math.floor(session?.expires_at - now() / 1000);
      if (!(expiresIn > 0)) return null;
      try {
        // Compare-and-delete: concurrent redemption cannot release the same grant twice.
        await store.delete(collection, id, { updateTime: record.updateTime });
      } catch (error) {
        if (error?.upstreamErrorStatus === "FAILED_PRECONDITION" ||
            error?.upstreamErrorStatus === "NOT_FOUND") return null;
        throw error;
      }
      return { access_token: session.access_token, token_type: "Bearer", expires_in: expiresIn };
    },
  };
}
