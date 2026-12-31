import test from "node:test";
import assert from "node:assert/strict";
import {
  accountGoogleSession, createSession, GOOGLE_EXTRA_SCOPES, GOOGLE_MEMBER_SCOPES,
  googleConnectionFor, restoreGoogleSignInConnection, resetGoogleSessionsForTests,
  setFirestoreGoogleSessionStoreForTests, googleAccountKey, hasSession, linkSaveSession, saveSessionFor,
  getLatestGoogleSessionId, GOOGLE_PENDING_SESSION_ID, forgetLinkedSession,
  disconnectGoogleAccount, finishGoogleConnection, publishSessionFor, listGoogleCalendarEvents,
} from "../src/services/googleDriveService.js";
import { resolveVerifiedUserIdentity } from "../src/services/userAuthService.js";
import { createGoogleSignInCallbackHandler } from "../src/routes/userAuthRouter.js";
import { afterSignInCookie } from "../src/middleware/signInFirst.js";

const owner = { memoryOwnerId: "primary-user", role: "owner" };
const maria = { memoryOwnerId: "identity-platform:maria", role: "member" };
const ivan = { memoryOwnerId: "identity-platform:ivan", role: "member" };
const scopes = [...GOOGLE_MEMBER_SCOPES, GOOGLE_EXTRA_SCOPES.youtube].join(" ");
const broader = scopes + " " + GOOGLE_EXTRA_SCOPES.drive;
const grant = (name, scope = scopes, sub = "sub-a", refresh = true, aud = "test-client") => ({
  access_token: name,
  ...(refresh ? { refresh_token: name + "-refresh" } : {}),
  expires_in: 3600,
  scope,
  id_token: ["a", Buffer.from(JSON.stringify({ iss: "accounts.google.com", sub, aud })).toString("base64url"), "s"].join("."),
});
const mockRefresh = (scope = broader) => async (url, init) => {
  assert.equal(url, "https://oauth2.googleapis.com/token");
  assert.equal(new URLSearchParams(init.body).get("grant_type"), "refresh_token");
  return new Response(JSON.stringify({ access_token: "refreshed", expires_in: 3600, scope }), { status: 200 });
};
const forbidden = () => assert.fail("unexpected provider call");

process.env.NODE_ENV = "test";
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";
process.env.GOOGLE_REDIRECT_URI = "https://novariumai.com/api/google/callback";
process.env.USER_SESSION_ENCRYPTION_KEY = "test-session-key-with-enough-entropy-123";
process.env.IDENTITY_PLATFORM_PROJECT_ID = "test-project";
process.env.IDENTITY_PLATFORM_API_KEY = "test-identity-api-key";
process.env.GOOGLE_SESSION_ENCRYPTION_KEY = "test-encryption";
process.env.PERSISTENCE_BACKEND = "local";
process.env.MEMORY_OWNER_ID = owner.memoryOwnerId;
test.beforeEach(() => {
  resetGoogleSessionsForTests();
  process.env.PERSISTENCE_BACKEND = "local";
});

test("canonical identity for previously linked owner and ordinary user", async () => {
  const identity = await resolveVerifiedUserIdentity(
    { id: "u", authProvider: "identity-platform", email: "ordinary@example.test" },
    { env: { MEMORY_OWNER_ID: "owner:configured" }, isPrimaryOwner: async () => true }
  );
  assert.equal(identity.memoryOwnerId, "owner:configured");
  assert.equal(identity.role, "owner");
  const member = await resolveVerifiedUserIdentity(
    { id: "u", authProvider: "identity-platform", email: "same-owner-email@example.test" },
    { env: {}, isPrimaryOwner: async () => false }
  );
  assert.equal(member.memoryOwnerId, "identity-platform:u");
  assert.equal(member.role, "member");
});

test("Google-only previously linked owner sets canonical cookie and skips duplicate base connect", async () => {
  let saved;
  const handler = createGoogleSignInCallbackHandler({
    finish: async () => ({
      user: { id: "u", authProvider: "identity-platform" },
      session: { access_token: "id", refresh_token: "r", expires_at: 9999999999 },
      googleTokens: grant("oauth"),
    }),
    getSession: async () => null,
    resolveGoogleOwner: (user) => resolveVerifiedUserIdentity(user, {
      env: {}, isPrimaryOwner: async () => true,
    }),
    saveGoogleSession: async (tokens, identity) => {
      saved = identity; return createSession(tokens, identity);
    },
  });
  const call = (path) => new Promise((resolve) => {
    let cookies;
    void handler({ query: { code: "code", state: "state" }, headers: {
      cookie: afterSignInCookie(path).split(";")[0],
    }}, {
      setHeader: (_name, value) => (cookies = value),
      redirect: (_status, location) => resolve({ cookies, location }),
    });
  });
  const result = await call("/api/google/connect");
  assert.equal(saved.memoryOwnerId, owner.memoryOwnerId);
  assert.equal(result.location, "/?google=connected");
  const id = result.cookies.find((v) => v.startsWith("synchron_google_session=")).split("=")[1].split(";")[0];
  assert.ok(await googleConnectionFor(id, owner));
  assert.equal(await googleConnectionFor(id, maria), null);
  const optional = await call("/api/google/connect?add=save");
  assert.equal(optional.location, "/api/google/connect?add=save");
});

test("same verified account repeated login without refresh keeps actual broader grant and linked step", async () => {
  const old = await createSession(grant("old", broader), owner);
  const save = await createSession(grant("save", "openid email " + GOOGLE_EXTRA_SCOPES.save), owner, { linkedKind: "save" });
  await linkSaveSession(old, save);
  const id = await restoreGoogleSignInConnection(grant("new", scopes, "sub-a", false), owner, { fetchImpl: mockRefresh() });
  assert.equal(id, old);
  assert.equal(await saveSessionFor(id), save);
  assert.ok((await googleConnectionFor(id, owner)).scopes.includes(GOOGLE_EXTRA_SCOPES.drive));
});

test("new partial consent never restores scope expressly declined at sign-in", async () => {
  const old = await createSession(grant("old", broader), owner);
  const partial = scopes.replace("https://www.googleapis.com/auth/calendar.events", "");
  const id = await restoreGoogleSignInConnection(grant("partial", partial, "sub-a", false), owner, { fetchImpl: forbidden });
  assert.notEqual(id, old);
  assert.ok(!(await googleConnectionFor(id, owner)).scopes.includes("https://www.googleapis.com/auth/calendar.events"));
  assert.ok(!(await googleConnectionFor(id, owner)).scopes.includes(GOOGLE_EXTRA_SCOPES.drive));
});

test("different Google subject or tenant cannot inherit an old grant", async () => {
  const old = await createSession(grant("old", broader), maria);
  await assert.rejects(restoreGoogleSignInConnection(grant("other", scopes, "sub-b", false), maria, { fetchImpl: forbidden }), { code: "GOOGLE_ACCOUNT_MISMATCH" });
  const otherTenant = await restoreGoogleSignInConnection(grant("otherTenant", scopes, "sub-a", false), ivan, { fetchImpl: forbidden });
  assert.equal(await googleConnectionFor(old, ivan), null);
  assert.ok(!(await googleConnectionFor(otherTenant, ivan)).scopes.includes(GOOGLE_EXTRA_SCOPES.drive));
  await assert.rejects(restoreGoogleSignInConnection(grant("wrongClient", scopes, "sub-a", false, "other-client"), maria, { fetchImpl: forbidden }), { code: "GOOGLE_ACCOUNT_MISMATCH" });
});

test("invalid grant drops old credentials; callback cannot resurrect without explicit retry", async () => {
  const old = await createSession(grant("old", broader), owner);
  await assert.rejects(restoreGoogleSignInConnection(grant("new", scopes, "sub-a", false), owner, {
    fetchImpl: async () => new Response('{"error":"invalid_grant"}', { status: 400 }),
  }), {code: "REFRESH_FAILED"});
  assert.equal(await hasSession(old), false);
  assert.equal(await accountGoogleSession("",owner),null);
});

test("transient refresh rejection keeps the existing local grant for a later successful read", async () => {
  const id = await createSession({ ...grant("old"), expires_in: 1 }, owner);
  let calls = 0;
  await assert.rejects(listGoogleCalendarEvents(id, 1, 1, async () => {
    calls++;
    return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
  }), {code: "GOOGLE_RESTORE_INCOMPLETE", status: 503});
  assert.equal(calls, 1);
  assert.ok(await hasSession(id));
  const events = await listGoogleCalendarEvents(id, 1, 1, async (url, init) => {
    calls++;
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "synthetic-new", expires_in: 3600 });
    assert.equal(init.headers.Authorization, "Bearer synthetic-new");
    return Response.json({ items: [] });
  });
  assert.deepEqual(events, []);
  assert.equal(calls, 3);
  assert.ok(await googleConnectionFor(id, owner));
  assert.equal(await googleConnectionFor(id, maria), null);
});

function indexedStore() {
  const records = new Map();
  const states = new Map();
  let rev = 0;
  let globalReads = 0;
  const store = {
    records,
    states,
    async getConsentState(key) { return states.get(key) || null; },
    async updateConsentState(key,entries,version) {
      if(states.get(key)?.updateTime!==version)throw new Error("conflict");
      states.set(key,{entries,updateTime:String(++rev)});
    },
    async createConsentSession(id, payload, {accountKey, entries, stateVersion, previousId, previousVersion} = {}) {
      if (records.has(id) || (previousVersion && records.get(previousId)?.updateTime !== previousVersion) ||
          (entries && states.get(accountKey)?.updateTime !== stateVersion)) throw new Error("conflict");
      records.set(id, {payload, updateTime:String(++rev)});
      if (entries) states.set(accountKey,{entries,updateTime:String(++rev)});
    },
    async linkVersions(id,payload,updateTime,linkedId,linkedVersion) {
      if (records.get(id)?.updateTime !== updateTime || records.get(linkedId)?.updateTime !== linkedVersion)
        throw new Error("conflict");
      records.set(id,{payload,updateTime:String(++rev)});
    },
    async unlinkVersions(id,payload,updateTime,linkedId,linkedVersion) {
      if (records.get(id)?.updateTime !== updateTime ||
          (linkedId && records.get(linkedId)?.updateTime !== linkedVersion))
        throw new Error("conflict");
      records.set(id,{payload,updateTime:String(++rev)});
      if (linkedId) records.delete(linkedId);
    },
    get globalReads() { return globalReads; },
    async get(id) { return records.get(id)?.payload || null; },
    async getVersion(id) { return records.get(id) || null; },
    async set(id, payload, { updateTime } = {}) {
      if (updateTime && records.get(id)?.updateTime !== updateTime) throw new Error("conflict");
      records.set(id, { payload, updateTime: String(++rev) });
    },
    async deleteVersion(id, updateTime) {
      if (records.get(id)?.updateTime !== updateTime) throw new Error("conflict");
      records.delete(id);
    },
    async delete(id) { records.delete(id); },
    async listForAccount(accountKey, limit) {
      const rows = [...records].reverse().filter(([, v]) => v.payload.accountKey === accountKey)
        .slice(0, limit).map(([id, v]) => ({ id, payload: v.payload }));
      return { rows, complete: rows.length < limit };
    },
    async listLatest(limit) {
      globalReads++;
      return [...records].reverse().slice(0, limit).map(([id, v]) => ({ id, payload: v.payload }));
    },
  };
  return store;
}

test("owner scoped indexed restore unaffected by 101 newer unrelated accounts; no stale cache after remote delete", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore();
  setFirestoreGoogleSessionStoreForTests(store);
  const id = await createSession(grant("mine"), owner);
  assert.equal(store.records.get(id).payload.accountKey, googleAccountKey(owner.memoryOwnerId));
  for (let i=0; i<101; i++) await createSession(grant("other"+i), { memoryOwnerId: "other:"+i, role:"member" });
  const restored = await accountGoogleSession("", owner);
  assert.equal(restored.id, id);
  assert.equal(store.globalReads, 0);
  store.records.delete(id);
  assert.equal(await googleConnectionFor(id, owner), null);
  assert.equal(await accountGoogleSession(id, owner), null);
});

test("revoked between refresh and write cannot be recreated or silently replaced", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore();
  setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("old", broader), owner);
  await assert.rejects(restoreGoogleSignInConnection(grant("new", scopes, "sub-a", false), owner, {
    fetchImpl: async (url, init) => {
      store.records.delete(old);
      return mockRefresh()(url, init);
    },
  }), {code: "GOOGLE_SESSION_PERSISTENCE_FAILED"});
  assert.equal(store.records.size, 0);
});

test("mounted verified Google callback, real identity middleware and direct Calendar route restore after logout/new host", async () => {
  const { default: express } = await import("express");
  const { default: request } = await import("supertest");
  const { createRequireOwnerSession } = await import("../src/middleware/ownerAuth.js");
  const { resolveUserSession, userSessionCookie } = await import("../src/services/userAuthService.js");
  const { finishGoogleSignIn, startGoogleSignIn } = await import("../src/services/googleSignInService.js");
  const { default: googleDriveRouter } = await import("../src/routes/googleDriveRouter.js");
  process.env.USER_REGISTRATION_MODE = "public";
  let selected = grant("first");
  const idpOwner = { id: "mounted-owner", authProvider: "identity-platform", emailVerified: true };
  const idpMember = { id: "fresh-member", authProvider: "identity-platform", emailVerified: true };
  const identitySession = (name) => ({
    access_token: name, refresh_token: "idp-refresh", expires_at: Math.floor(Date.now()/1000) + 3600,
  });
  const primary = async (user) => user.id === idpOwner.id;
  const idp = {auth:{
    signInWithGoogleIdToken: async ({idToken}) => {
      assert.equal(idToken, selected.id_token);
      return { data: { user: idpOwner, session: identitySession("owner-idp") } };
    },
    getUser: async (access) => ({
      data: { user: access === "owner-idp" ? idpOwner : idpMember }
    }),
  }};
  const orig = globalThis.fetch;
  let providerCalls = 0;
  let refreshCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://oauth2.googleapis.com/token") {
      refreshCalls++;
      assert.equal(new URLSearchParams(init.body).get("refresh_token"), "first-refresh");
      return new Response(JSON.stringify({ access_token: "renewed", expires_in: 3600, scope: scopes }), { status: 200 });
    }
    assert.ok(String(url).startsWith("https://www.googleapis.com/calendar/v3/"));
    providerCalls++;
    assert.equal(init.headers.Authorization, "Bearer renewed");
    return new Response(JSON.stringify({items:[{
      id: "test-evt", summary: "SYNTHETIC-EVENT-47", start:{date:"2027-01-02"}, end:{date:"2027-01-03"},
    }]}), {status:200});
  };
  try {
    const app = express();
    app.get("/api/google/callback", createGoogleSignInCallbackHandler({
      finish: (args) => finishGoogleSignIn(args, {
        fetchImpl: async (url, init) => {
          assert.equal(url, "https://oauth2.googleapis.com/token");
          assert.equal(new URLSearchParams(init.body).get("grant_type"), "authorization_code");
          return new Response(JSON.stringify(selected), {status:200});
        },
        client: idp,
        approveAccess: async () => {},
      }),
      getSession: async () => null,
      resolveGoogleOwner: (user) => resolveVerifiedUserIdentity(user, {isPrimaryOwner:primary}),
      logError: () => {},
    }));
    app.use("/api/google", createRequireOwnerSession({
      getSession: async () => null,
      getUserSession: (cookie) => resolveUserSession(cookie, {
        client: idp, requireTesterAccess: async () => {}, isPrimaryOwner: primary,
      }),
    }), googleDriveRouter);
    const cookieOf = (res, name) => res.headers["set-cookie"]?.find((value) => value.startsWith(name+"="))?.split(";")[0];
    const signIn = async (host) => {
      const start = startGoogleSignIn({startHost:host});
      const state = new URL(start.url).searchParams.get("state");
      return request(app).get("/api/google/callback").set("Host",host)
        .set("Cookie",start.cookie.split(";")[0]).query({code:"synthetic",state});
    };
    const first = await signIn("cloudaicore.com");
    assert.equal(first.status,302);
    const oldGoogle = cookieOf(first,"synchron_google_session");
    assert.ok(oldGoogle);
    // Browser logged out: remaining Google cookie alone cannot authenticate.
    const loggedOut = await request(app).get("/api/google/calendar/events")
      .set("Host","cloudaicore.com").set("Cookie",oldGoogle);
    assert.equal(loggedOut.status,401);
    assert.equal(providerCalls,0);
    // Repeat login on public host without a refresh token. Actual callback
    // verifies identity and state, uses existing same-tenant grant.
    selected = grant("second",scopes,"sub-a",false);
    const second = await signIn("novariumai.com");
    assert.equal(second.status,302);
    assert.equal(second.headers.location,"/");
    assert.equal(cookieOf(second,"synchron_google_session"),oldGoogle);
    assert.equal(refreshCalls,1);
    const user = cookieOf(second,"synchron_user_session");
    // No Google cookie on this host's request: route restores by verified tenant.
    const events = await request(app).get("/api/google/calendar/events")
      .set("Host","novariumai.com").set("Cookie",user);
    assert.equal(events.status,200);
    assert.equal(events.body.events[0].title,"SYNTHETIC-EVENT-47");
    assert.equal(cookieOf(events,"synchron_google_session"),oldGoogle);
    assert.equal(providerCalls,1);
    // Different local user cannot restore or use the owner's token, even
    // with an owner Google cookie. No network request is made.
    const memberCookie = userSessionCookie(identitySession("member-idp")).split(";")[0];
    const wrong = await request(app).get("/api/google/calendar/events")
      .set("Host","novariumai.com").set("Cookie",memberCookie+"; "+oldGoogle);
    assert.equal(wrong.status,401);
    assert.equal(providerCalls,1);
    // Same local identity, different verified Google subject: visible
    // mismatch and marker, never use old account to access calendar.
    selected = grant("third",scopes,"sub-other",false);
    const mismatch = await signIn("novariumai.com");
    assert.equal(mismatch.headers.location,"/?google=error&reason=account");
    const denied = await request(app).get("/api/google/calendar/events")
      .set("Host","novariumai.com")
      .set("Cookie",cookieOf(mismatch,"synchron_user_session")+"; "+cookieOf(mismatch,"synchron_google_session"));
    assert.equal(denied.status,401);
    const pending = await request(app).get("/api/google/status").set("Host","novariumai.com")
      .set("Cookie",cookieOf(mismatch,"synchron_user_session")+"; "+cookieOf(mismatch,"synchron_google_session"));
    assert.deepEqual(pending.body,{connected:false,connectionState:"pending",canRestore:false});
    assert.equal(providerCalls,1);
  } finally { globalThis.fetch = orig; }
});

test("legacy cookie indexes only its own existing encrypted record using CAS, never scans globally", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore();
  setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("legacy"), owner);
  delete store.records.get(old).payload.accountKey; // pre-index stored format
  assert.equal(await accountGoogleSession("",maria),null);
  assert.equal(store.globalReads,0);
  assert.equal(await googleConnectionFor(old,maria),null);
  assert.equal(store.records.get(old).payload.accountKey,undefined);
  assert.ok(await googleConnectionFor(old,owner));
  assert.equal(store.records.get(old).payload.accountKey,googleAccountKey(owner.memoryOwnerId));
  assert.equal((await accountGoogleSession("",owner)).id,old);
  assert.equal(store.globalReads,0);
});

test("partial consent fences every old matching grant and device cookie, but not another tenant or verified subject", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore();
  setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("old",broader),owner);
  const old2 = await createSession(grant("older",broader),owner);
  // A pre-index canonical grant must also be fenced when its cookie arrives.
  delete store.records.get(old2).payload.accountKey;
  const otherTenant = await createSession(grant("foreign",broader),maria);
  // This separately explicit grant belongs to the same local person but
  // has a different verified Google subject; do not invalidate it.
  const otherSubject = await createSession(grant("other-sub",broader,"sub-b"),owner);
  // Latest main before sign-in is the original selected subject.
  const selected = await createSession(grant("selected",broader),owner);
  const unknown = await createSession({ ...grant("unknown",broader), id_token:"unknown" },owner);
  // Choose matching latest verified grant by making selected latest again.
  const selectedRow = store.records.get(selected);
  store.records.delete(selected); store.records.set(selected,selectedRow);
  const partial = scopes.replace("https://www.googleapis.com/auth/calendar.events","");
  const current = await restoreGoogleSignInConnection(grant("partial",partial,"sub-a",false),owner,{fetchImpl:forbidden});
  assert.equal(await googleConnectionFor(old,owner),null);
  assert.equal(await googleConnectionFor(old2,owner),null);
  assert.equal(await googleConnectionFor(unknown,owner),null);
  assert.ok(await googleConnectionFor(otherTenant,maria));
  assert.ok(await googleConnectionFor(otherSubject,owner));
  assert.equal((await accountGoogleSession(old,owner)).id,current);
  assert.equal((await accountGoogleSession(old2,owner)).id,current);
  const data = await googleConnectionFor(current,owner);
  // Exact scope tokens, not a URL substring. The returned grant must match
  // the partial consent in full: Calendar absent, Contacts still granted.
  const expectedScopes = new Set(partial.split(/\s+/u).filter(Boolean));
  assert.deepEqual(new Set(data.scopes), expectedScopes);
  await assert.rejects(getLatestGoogleSessionId(),{code:"GOOGLE_RESTORE_INCOMPLETE"});
  // Even if an unrelated authorized subject is used later, the stale
  // subject-A cookie follows subject A's narrow replacement, not subject B.
  const otherRow = store.records.get(otherSubject);
  store.records.delete(otherSubject); store.records.set(otherSubject,otherRow);
  assert.equal((await accountGoogleSession(old,owner)).id,current);
});

test("consent replacement and fence are atomic under a concurrent disconnect", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("old",broader),owner);
  const commit = store.createConsentSession.bind(store);
  store.createConsentSession = async (...args) => {
    store.records.delete(old);
    return commit(...args);
  };
  const partial = scopes.replace("https://www.googleapis.com/auth/calendar.events","");
  await assert.rejects(restoreGoogleSignInConnection(grant("narrow",partial),owner,{fetchImpl:forbidden}),
    {code:"GOOGLE_SESSION_PERSISTENCE_FAILED"});
  assert.equal(store.records.size,0);
  assert.equal(store.states.size,0);
});

test("separately approved step linkage cannot resurrect a main grant deleted between read and commit", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const main = await createSession(grant("main"),owner);
  const save = await createSession(grant("save","openid email "+GOOGLE_EXTRA_SCOPES.save),owner,{linkedKind:"save"});
  const link = store.linkVersions.bind(store);
  store.linkVersions = async (...args) => { store.records.delete(main); return link(...args); };
  assert.equal(await linkSaveSession(main,save),false);
  assert.equal(await hasSession(main),false);
  assert.equal(await hasSession(save),true);
});

test("disconnect just after successful CAS refresh does not create another grant in same callback", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("old",broader),owner);
  const set = store.set.bind(store);
  store.set = async (id,payload,options) => {
    await set(id,payload,options);
    if (id===old && options?.updateTime) store.records.delete(old);
  };
  await assert.rejects(restoreGoogleSignInConnection(grant("new",scopes,"sub-a",false),owner,{fetchImpl:mockRefresh()}),
    {code:"GOOGLE_RESTORE_INCOMPLETE"});
  assert.equal(store.records.size,0);
});

test("transient grant lookup failure sets pending marker and prevents restoring unmatched subject after recovery", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("old"),owner);
  const listForAccount = store.listForAccount.bind(store);
  store.listForAccount = async () => { throw new Error("temporary storage outage"); };
  const handler = createGoogleSignInCallbackHandler({
    finish: async () => ({
      user:{id:"u",authProvider:"identity-platform"},
      session:{access_token:"id",refresh_token:"r",expires_at:9999999999},
      googleTokens:grant("new",scopes,"sub-b",false),
    }),
    getSession:async()=>null,
    resolveGoogleOwner:async()=>owner,
    logError:()=>{},
  });
  const result = await new Promise((resolve) => {
    let cookies;
    void handler({query:{code:"c",state:"s"},headers:{cookie:`synchron_google_session=${old}`}},{
      setHeader:(_name,value)=>{cookies=value;},
      redirect:(_status,location)=>resolve({cookies,location}),
    });
  });
  assert.equal(result.location,"/?google=pending");
  assert.ok(result.cookies.some((cookie)=>cookie.startsWith("synchron_google_session="+GOOGLE_PENDING_SESSION_ID)));
  store.listForAccount = listForAccount;
  assert.equal(await accountGoogleSession(GOOGLE_PENDING_SESSION_ID,owner),null);
  assert.ok(await googleConnectionFor(old,owner)); // prior grant was not revoked, merely not auto-used here
});

test("identity-only, accountless and scopeless legacy grants cannot be automatically restored", async () => {
  const accountless = await createSession(grant("accountless"),null);
  const unknownScope = await createSession({...grant("scopeless"),scope:undefined},owner);
  assert.equal(await googleConnectionFor(accountless,owner),null);
  assert.equal(await googleConnectionFor(unknownScope,owner),null);
  assert.equal(await getLatestGoogleSessionId(),null);
  const previous = await createSession(grant("previous",broader),owner);
  await assert.rejects(restoreGoogleSignInConnection(grant("identity-only","openid email profile","sub-a",false),owner,{fetchImpl:forbidden}),
    {code:"GOOGLE_SCOPE_REQUIRED"});
  assert.equal(await googleConnectionFor(previous,owner),null);
  assert.equal(await getLatestGoogleSessionId(),null);
});

test("real OAuth store uses atomic consent and link versions against transactional document store", async () => {
  const {createLocalDocumentStore} = await import("../src/services/localDocumentStore.js");
  const {createFirestoreOAuthSessionStore} = await import("../src/services/firestoreOAuthSessionStore.js");
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = createFirestoreOAuthSessionStore({provider:"google",documentStore:createLocalDocumentStore()});
  setFirestoreGoogleSessionStoreForTests(store);
  const old = await createSession(grant("old",broader),owner);
  const partial = scopes.replace("https://www.googleapis.com/auth/calendar.events","");
  const current = await restoreGoogleSignInConnection(grant("narrow",partial),owner,{fetchImpl:forbidden});
  assert.notEqual(current,old);
  assert.equal(await googleConnectionFor(old,owner),null);
  assert.equal(await getLatestGoogleSessionId(),current);
  const state = await store.getConsentState(googleAccountKey(owner.memoryOwnerId));
  assert.deepEqual(Object.values(state.entries),[current]);
  const save = await createSession(grant("save","openid email "+GOOGLE_EXTRA_SCOPES.save),owner,{linkedKind:"save"});
  assert.equal(await linkSaveSession(current,save),true);
  assert.equal(await saveSessionFor(current),save);
});

test("denied identity A never causes automatic selection of another verified identity B; explicit B cookie still works", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const a = await createSession(grant("a",scopes,"sub-a"),owner);
  const b = await createSession(grant("b",scopes,"sub-b"),owner);
  await assert.rejects(accountGoogleSession("",owner),{code:"GOOGLE_RESTORE_INCOMPLETE"});
  await assert.rejects(restoreGoogleSignInConnection(grant("denied","openid email","sub-a",false),owner,{
    fetchImpl:forbidden,
  }),{code:"GOOGLE_SCOPE_REQUIRED"});
  assert.equal(await accountGoogleSession(a,owner),null);
  assert.equal((await accountGoogleSession(b,owner)).id,b);
  await assert.rejects(accountGoogleSession("",owner),{code:"GOOGLE_RESTORE_INCOMPLETE"});
  await assert.rejects(getLatestGoogleSessionId(),{code:"GOOGLE_RESTORE_INCOMPLETE"});
  const {default:express} = await import("express");
  const {default:request} = await import("supertest");
  const {default:router} = await import("../src/routes/googleDriveRouter.js");
  const app = express(); app.use((req,_res,next)=>{req.owner=owner;next();}); app.use("/api/google",router);
  const pending = await request(app).get("/api/google/status").expect(200);
  assert.deepEqual(pending.body,{connected:false,connectionState:"pending",canRestore:false});
  // A later explicit sign-in for the same verified A may authorize its
  // own data again without borrowing B or resurrecting any old A record.
  const reauthorized = await restoreGoogleSignInConnection(grant("reauthorized",scopes,"sub-a",true),owner,{fetchImpl:forbidden});
  assert.equal((await accountGoogleSession(reauthorized,owner)).id,reauthorized);
  assert.equal(await googleConnectionFor(a,owner),null);
  assert.equal((await accountGoogleSession(b,owner)).id,b);
  await assert.rejects(accountGoogleSession("",owner),{code:"GOOGLE_RESTORE_INCOMPLETE"});
});

test("unlink cannot resurrect deleted main or remove a separate grant on stale version", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const main = await createSession(grant("main"),owner);
  const save = await createSession(grant("save","openid email "+GOOGLE_EXTRA_SCOPES.save),owner,{linkedKind:"save"});
  assert.equal(await linkSaveSession(main,save),true);
  const unlink = store.unlinkVersions.bind(store);
  store.unlinkVersions = async (...args) => { store.records.delete(main); return unlink(...args); };
  assert.equal(await forgetLinkedSession(main,save),false);
  assert.equal(await hasSession(main),false);
  assert.equal(await hasSession(save),true);
});

test("verified link write rejects different subject/client/tenant without replacing valid step", async () => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  const store = indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const main = await createSession(grant("main"),owner);
  const save = await createSession(grant("save","openid email "+GOOGLE_EXTRA_SCOPES.save),owner,{linkedKind:"save"});
  const otherSubject = await createSession(grant("other","openid email "+GOOGLE_EXTRA_SCOPES.save,"sub-b"),owner,{linkedKind:"save"});
  const otherClient = await createSession(grant("client","openid email "+GOOGLE_EXTRA_SCOPES.save,"sub-a",true,"other-client"),owner,{linkedKind:"save"});
  const otherTenant = await createSession(grant("tenant","openid email "+GOOGLE_EXTRA_SCOPES.save),maria,{linkedKind:"save"});
  assert.equal(await linkSaveSession(main,save),true);
  for (const other of [otherSubject,otherClient,otherTenant]) assert.equal(await linkSaveSession(main,other),false);
  assert.equal(await saveSessionFor(main),save);
});

test("pending marker denies all mounted Workspace fallback routes without calling provider", async () => {
  const {default:express} = await import("express");
  const {default:request} = await import("supertest");
  const {default:router} = await import("../src/routes/googleDriveRouter.js");
  await createSession(grant("old",scopes+" "+GOOGLE_EXTRA_SCOPES.tasks+" "+GOOGLE_EXTRA_SCOPES.photos),owner);
  const app=express(); app.use(express.json());
  app.use((req,_res,next)=>{req.owner=owner;next();}); app.use("/api/google",router);
  const calls=[];
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async (url,options)=>{
    calls.push({url:String(url),auth:options?.headers?.Authorization});
    return Response.json({items:[],tasks:[],id:"synthetic",spreadsheetId:"synthetic",documentId:"synthetic"});
  };
  try {
    const cookie="synchron_google_session="+GOOGLE_PENDING_SESSION_ID;
    assert.equal((await request(app).get("/api/google/status").set("Cookie",cookie)).body.connectionState,"pending");
    const paths=[
      ["get","/tasks"],["post","/tasks"],["post","/docs"],["post","/sheets"],
      ["post","/slides"],["post","/photos/session"],["get","/photos/session/synthetic"],
    ];
    const results=[];
    for(const [method,path] of paths){
      let call=request(app)[method]("/api/google"+path).set("Cookie",cookie);
      if(method==="post")call=call.send({title:"synthetic",text:"synthetic",rows:[["synthetic"]]});
      results.push({path,status:(await call).status});
    }
    assert.deepEqual(calls,[],"pending must never send a previous token to a provider");
    assert.ok(results.every(({status})=>status>=400),JSON.stringify(results));
  } finally {globalThis.fetch=oldFetch;}
});

test("successful explicit disconnect tombstones A without blocking future unique verified B", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const narrow=scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,"");
  const a=await restoreGoogleSignInConnection(grant("a",narrow,"sub-a"),owner,{fetchImpl:forbidden});
  const old=globalThis.fetch;
  globalThis.fetch=async(url)=>{assert.equal(url,"https://oauth2.googleapis.com/revoke");return new Response("",{status:200});};
  try {await disconnectGoogleAccount(a,owner);} finally {globalThis.fetch=old;}
  const b=await restoreGoogleSignInConnection(grant("b",scopes,"sub-b"),owner,{fetchImpl:forbidden});
  assert.equal((await accountGoogleSession("",owner)).id,b);
  assert.equal(await getLatestGoogleSessionId(),b);
  assert.equal(await googleConnectionFor(a,owner),null);
});

test("explicit add=youtube after fenced grant preserves separately verified upload and save tokens", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const narrow=scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,"");
  const old=await restoreGoogleSignInConnection(grant("narrow",narrow),owner,{fetchImpl:forbidden});
  await finishGoogleConnection(grant("publish","openid email "+GOOGLE_EXTRA_SCOPES.publish),owner,{previousId:old,linked:"publish"});
  await finishGoogleConnection(grant("save","openid email "+GOOGLE_EXTRA_SCOPES.save),owner,{previousId:old,linked:"save"});
  const upload=await publishSessionFor(old);
  const save=await saveSessionFor(old);
  assert.ok(upload && save && save!==old);
  const {id:current}=await finishGoogleConnection(grant("with-youtube",scopes),owner,{previousId:old});
  assert.notEqual(current,old);
  assert.equal(await googleConnectionFor(old,owner),null);
  assert.equal(await publishSessionFor(current),upload);
  assert.equal(await saveSessionFor(current),save);
});

test("successful session read followed by failed consent fence read normalizes to restore-incomplete", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const id=await createSession(grant("current"),owner);
  assert.ok(await store.getVersion(id));
  store.getConsentState=async()=>{throw Object.assign(new Error("synthetic"),{code:"FIRESTORE_UNAVAILABLE"});};
  await assert.rejects(googleConnectionFor(id,owner),{code:"GOOGLE_RESTORE_INCOMPLETE"});
});

test("revoked tombstone denies a stale old record yet does not make B ambiguous", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const a=await restoreGoogleSignInConnection(grant("a",scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,""),"sub-a"),owner,{fetchImpl:forbidden});
  const stale=store.records.get(a);
  const original=globalThis.fetch;
  globalThis.fetch=async (url)=>{assert.equal(url,"https://oauth2.googleapis.com/revoke");return new Response("",{status:200});};
  try {await disconnectGoogleAccount(a,owner);} finally {globalThis.fetch=original;}
  // Simulate a stale stored copy discovered after completed disconnection.
  store.records.set(a,stale);
  const b=await restoreGoogleSignInConnection(grant("b",scopes,"sub-b"),owner,{fetchImpl:forbidden});
  assert.equal(await googleConnectionFor(a,owner),null);
  assert.equal(await accountGoogleSession(a,owner),null);
  assert.equal((await accountGoogleSession("",owner)).id,b);
});

test("disconnect's consent tombstone CAS does not overwrite a concurrent explicit reauthorization", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const a=await restoreGoogleSignInConnection(grant("a",scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,"")),owner,{fetchImpl:forbidden});
  const update=store.updateConsentState.bind(store);
  let replacement;
  store.updateConsentState=async (...args)=>{
    replacement=await restoreGoogleSignInConnection(grant("fresh",scopes),owner,{fetchImpl:forbidden});
    return update(...args);
  };
  const original=globalThis.fetch;
  globalThis.fetch=async(url)=>{assert.equal(url,"https://oauth2.googleapis.com/revoke");return new Response("",{status:200});};
  try {
    await assert.rejects(disconnectGoogleAccount(a,owner),{code:"GOOGLE_RESTORE_INCOMPLETE"});
  } finally {globalThis.fetch=original;}
  assert.ok(replacement);
  assert.equal(await googleConnectionFor(a,owner),null);
  assert.ok(await googleConnectionFor(replacement,owner));
});

test("explicit fenced main replacement fails closed if prior main is revoked before atomic commit", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const old=await restoreGoogleSignInConnection(grant("narrow",scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,"")),owner,{fetchImpl:forbidden});
  await finishGoogleConnection(grant("publish","openid email "+GOOGLE_EXTRA_SCOPES.publish),owner,{previousId:old,linked:"publish"});
  const upload=await publishSessionFor(old);
  const commit=store.createConsentSession.bind(store);
  store.createConsentSession=async (...args)=>{store.records.delete(old);return commit(...args);};
  await assert.rejects(finishGoogleConnection(grant("new",scopes),owner,{previousId:old}),{code:"GOOGLE_SESSION_PERSISTENCE_FAILED"});
  assert.equal(await hasSession(old),false);
  assert.equal(await hasSession(upload),true);
  assert.equal(store.records.size,1);
});

test("fenced carry cannot reattach a concurrently revoked upload step", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const old=await restoreGoogleSignInConnection(grant("narrow",scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,"")),owner,{fetchImpl:forbidden});
  await finishGoogleConnection(grant("publish","openid email "+GOOGLE_EXTRA_SCOPES.publish),owner,{previousId:old,linked:"publish"});
  const upload=await publishSessionFor(old);
  const link=store.linkVersions.bind(store);
  store.linkVersions=async (...args)=>{store.records.delete(upload);return link(...args);};
  const {id:current}=await finishGoogleConnection(grant("new",scopes),owner,{previousId:old});
  assert.ok(await googleConnectionFor(current,owner));
  assert.equal(await publishSessionFor(current),null);
  assert.equal(await hasSession(upload),false);
});

test("repeat disconnect of a tombstoned account cannot report success over competing consent", async () => {
  process.env.PERSISTENCE_BACKEND="firestore";
  const store=indexedStore(); setFirestoreGoogleSessionStoreForTests(store);
  const a=await restoreGoogleSignInConnection(grant("a",scopes.replace(GOOGLE_EXTRA_SCOPES.youtube,"")),owner,{fetchImpl:forbidden});
  const old=globalThis.fetch;
  globalThis.fetch=async(url)=>{assert.equal(url,"https://oauth2.googleapis.com/revoke");return new Response("",{status:200});};
  try {await disconnectGoogleAccount(a,owner);} finally {globalThis.fetch=old;}
  const update=store.updateConsentState.bind(store);
  let replacement;
  store.updateConsentState=async(...args)=>{
    replacement=await restoreGoogleSignInConnection(grant("new",scopes),owner,{fetchImpl:forbidden});
    return update(...args);
  };
  await assert.rejects(disconnectGoogleAccount(null,owner),{code:"GOOGLE_RESTORE_INCOMPLETE"});
  assert.ok(await googleConnectionFor(replacement,owner));
});
