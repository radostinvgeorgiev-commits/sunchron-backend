import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createNativeReadSession } from "../src/middleware/ownerAuth.js";
import { callbackForStart } from "../src/middleware/startOnCallbackOrigin.js";
import { createGoogleSignInCallbackHandler, createMobileTokenHandler } from "../src/routes/userAuthRouter.js";
import { encodeFirestoreFields, decodeFirestoreFields } from "../src/services/firestoreDocumentStore.js";
import { googleMobileSignInContext, startGoogleSignIn } from "../src/services/googleSignInService.js";
import { createMobileSignInGrants, mobileSignInRequest } from "../src/services/mobileSignInService.js";
import { resolveMobileUser } from "../src/services/userAuthService.js";

const env = {
  GOOGLE_SIGN_IN: "on", GOOGLE_SIGN_IN_CLIENT_ID: "google-id", GOOGLE_SIGN_IN_CLIENT_SECRET: "fake-secret",
  GOOGLE_REDIRECT_URI: "https://cloudaicore.com/api/google/callback",
  AUTH_BACKEND: "identity-platform", IDENTITY_PLATFORM_PROJECT_ID: "demo-project",
  IDENTITY_PLATFORM_API_KEY: "fake-api-key-twenty-characters",
  USER_SESSION_ENCRYPTION_KEY: "fake-encryption-key-for-mobile-tests",
};
const verifier = "v".repeat(43);
const request = {
  challenge: createHash("sha256").update(verifier).digest("base64url"),
  state: "app-state-which-is-long-enough-123",
};
let time = 1796057306000;
const session = { access_token: "id.token.demo", refresh_token: "do-not-store-or-return", expires_at: time / 1000 + 300 };
const oauthEnv = { ...env, USER_REGISTRATION_MODE: "public" };

function recordStore() {
  const records = new Map();
  return {
    records,
    async set(_collection, id, fields, options) {
      assert.deepEqual(options, { createOnly: true });
      assert.equal(records.has(id), false);
      records.set(id, { data: decodeFirestoreFields(encodeFirestoreFields(fields)), updateTime: new Date(time).toISOString() });
    },
    async get(_collection, id, options) {
      assert.deepEqual(options, { includeMetadata: true });
      return records.get(id);
    },
    async delete(_collection, id, { updateTime }) {
      if (!records.get(id) || records.get(id).updateTime !== updateTime) {
        throw Object.assign(new Error("fake compare conflict"), { upstreamErrorStatus: "FAILED_PRECONDITION" });
      }
      records.delete(id);
    },
  };
}

function response() {
  return {
    headers: {}, statusCode: 200, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    sendStatus(code) { this.status(code); return this; },
    redirect(code, href) { this.status(code); this.href = href; return this; },
  };
}

test("native grants are short, opaque and single-use even for concurrent valid callers", async () => {
  const store = recordStore();
  const grants = createMobileSignInGrants({ env, store, now: () => time });
  const code = await grants.issue({ request, session });
  const stored = JSON.stringify([...store.records]);
  for (const secret of [session.access_token, session.refresh_token, code]) assert.equal(stored.includes(secret), false);
  assert.equal(await grants.redeem({ code, code_verifier: "a".repeat(43) }), null);
  const claims = await Promise.all([0, 1].map(() => grants.redeem({ code, code_verifier: verifier })));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.deepEqual(claims.find(Boolean), { access_token: session.access_token, token_type: "Bearer", expires_in: 300 });
  assert.equal(await grants.redeem({ code, code_verifier: verifier }), null);
  const stale = await grants.issue({ request, session });
  time += 90_000;
  assert.equal(await grants.redeem({ code: stale, code_verifier: verifier }), null);
  time -= 90_000;
});

test("mobile callback is pinned and checks the Google browser state cookie first", async () => {
  assert.deepEqual(mobileSignInRequest({
    code_challenge_method: "S256", code_challenge: request.challenge,
    state: request.state, redirect_uri: "https://unrelated.example/",
  }), request);
  assert.equal(mobileSignInRequest({ code_challenge_method: "plain" }), null);
  assert.equal(callbackForStart("/api/auth/mobile/start", oauthEnv), oauthEnv.GOOGLE_REDIRECT_URI);
  const start = startGoogleSignIn({ env: oauthEnv, mobile: request });
  const state = new URL(start.url).searchParams.get("state");
  const cookie = start.cookie.split(";")[0];
  assert.deepEqual(googleMobileSignInContext({ state, cookieHeader: cookie }), request);
  assert.equal(googleMobileSignInContext({ state, cookieHeader: "unrelated=x" }), null);
  const handler = createGoogleSignInCallbackHandler({
    mobileEnabled: () => true,
    finish: async () => ({ session }),
    getSession: () => assert.fail("web owner-link must not be evaluated"),
    issueMobileCode: async (input) => {
      assert.deepEqual(input, { request, session });
      return "single-use-novarium-code";
    },
  });
  const res = response();
  await handler({ query: { state }, headers: { cookie } }, res);
  assert.equal(res.href, "https://novariumai.com/mobile-callback?code=single-use-novarium-code&state=" + request.state);
  assert.match(res.headers["Set-Cookie"], /^__Host-novarium_google_mobile_state=.*Max-Age=0/u);
  assert.equal(res.headers["Referrer-Policy"], "no-referrer");
  assert.doesNotMatch(res.href, /id\.token\.demo/u);
});

test("native endpoint and bearer are off by default; native bearer is not web authority", async () => {
  const off = response();
  await createMobileTokenHandler({ enabled: () => false, redeem: () => assert.fail("disabled") })({}, off);
  assert.equal(off.statusCode, 404);
  const owner = { memoryOwnerId: "identity-platform:abc" };
  const middleware = createNativeReadSession({
    web: (_req, res) => res.status(403).json({ web: true }),
    allowPath: (path) => path === "/conversations", enabled: () => true,
    getUser: async (token) => token === session.access_token ? owner : null,
  });
  const headers = { authorization: `Bearer ${session.access_token}`, cookie: "dummy=ignored" };
  const matched = { method: "GET", path: "/conversations", headers };
  await middleware(matched, response(), () => {});
  assert.equal(matched.owner, owner);
  for (const [method, path] of [["POST", "/conversations"], ["GET", "/profile"]]) {
    const res = response();
    await middleware({ method, path, headers }, res, () => assert.fail("outside scope"));
    assert.deepEqual(res.body, { web: true });
  }
  const rejected = response();
  await middleware({ ...matched, headers: { ...headers, authorization: "Bearer incorrect" } }, rejected, () => assert.fail("invalid"));
  assert.equal(rejected.statusCode, 401);
});

test("mobile verification uses the website's Identity Platform account and revocation rules", async () => {
  const user = { id: "same-google-user", email: "fixture@example.com", emailVerified: true };
  const checks = {
    env,
    client: { auth: { getUser: async (token) => {
      assert.equal(token, session.access_token);
      return { data: { user } };
    } } },
    requireTesterAccess: async () => {},
    isPrimaryOwner: async () => false,
  };
  assert.equal((await resolveMobileUser(session.access_token, checks)).memoryOwnerId, "identity-platform:same-google-user");
  assert.equal(await resolveMobileUser("web-cookie-not-a-token", checks), null);
  assert.equal(await resolveMobileUser(session.access_token, {
    ...checks, requireTesterAccess: async () => { throw Object.assign(new Error(), { code: "ACCOUNT_ACCESS_REVOKED" }); },
  }), null);
});
