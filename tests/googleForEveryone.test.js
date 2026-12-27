import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  accountGoogleSession,
  createSession,
  getLatestGoogleSessionId,
  googleConnectionFor,
  googleSessionCookie,
  resetGoogleSessionsForTests,
  sessionBelongsTo,
} from "../src/services/googleDriveService.js";

const owner = { memoryOwnerId: "owner:radko", role: "owner" };
process.env.MEMORY_OWNER_ID = owner.memoryOwnerId;
const DATA_SCOPE = "https://www.googleapis.com/auth/calendar.events";
process.env.GOOGLE_CLIENT_ID ||= "test-google-client";
const idToken = (sub) => "h." + Buffer.from(JSON.stringify({sub,iss:"accounts.google.com",aud:process.env.GOOGLE_CLIENT_ID})).toString("base64url") + ".s";
const maria = { memoryOwnerId: "user:maria", role: "member" };
const ivan = { memoryOwnerId: "user:ivan", role: "member" };

test("each Google connection belongs only to the account that made it", async () => {
  resetGoogleSessionsForTests();
  const mine = await createSession({ access_token: "m", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("maria-google") }, maria);
  assert.equal(await sessionBelongsTo(mine, maria), true);
  assert.equal(await sessionBelongsTo(mine, ivan), false);
  assert.equal(await sessionBelongsTo(mine, owner), false);
  assert.equal(await sessionBelongsTo("", maria), false);
  assert.equal(await sessionBelongsTo(mine, null), false);
});

test("an older connection without an account belongs to the owner only", async () => {
  resetGoogleSessionsForTests();
  const legacy = await createSession({ access_token: "o", expires_in: 3600 });
  assert.equal(await sessionBelongsTo(legacy, owner), true);
  assert.equal(await sessionBelongsTo(legacy, maria), false);
});

test("owner tools never pick up a member's Google connection", async () => {
  resetGoogleSessionsForTests();
  const ownerSession = await createSession({ access_token: "o", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("owner-google") }, owner);
  await createSession({ access_token: "m", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("maria-google") }, maria);
  assert.equal(await getLatestGoogleSessionId(), ownerSession);
  resetGoogleSessionsForTests();
  await createSession({ access_token: "m", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("maria-google") }, maria);
  assert.equal(await getLatestGoogleSessionId(), null);
});

test("every signed-in account can connect Google; restore stays owner-only", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const server = read("../server.js");
  const mount = server.slice(server.indexOf('"/api/google",'), server.indexOf("googleDriveRouter,\n);") );
  assert.match(mount, /requireOwnerSession/u);
  assert.doesNotMatch(mount, /requirePrimaryOwner/u);
  const router = read("../src/routes/googleDriveRouter.js");
  assert.match(router, /router\.get\("\/restore", ownerOnly/u);
  assert.match(router, /router\.post\("\/analyze", publicAiBudgetContext/u);
  // The new connection belongs to the signed-in account.
  assert.match(router, /finishGoogleConnection\(tokens, req\.owner,/u);
  assert.match(router, /accountGoogleSession\(cookieSessionId\(req\), req\.owner\)/u);
  // The chat reads the same ownership check and the granted scopes in one
  // session read, the account's own connection (accountGoogleSession, which
  // checks googleConnectionFor; tests/chatToolInventory.test.js).
  assert.match(read("../src/routes/chat.js"), /accountGoogleSession\(\s*parseCookies\(req\.headers\.cookie\)\.synchron_google_session \|\| "",\s*req\.owner,\s*\)/u);
  assert.match(router, /accountGoogleSession\(cookieSessionId\(req\), req\.owner\)/u);
});

test("the chat's view of a Google connection belongs only to the account that made it", async () => {
  resetGoogleSessionsForTests();
  const mine = await createSession({ access_token: "m", expires_in: 3600, scope: `openid email ${DATA_SCOPE}`, id_token:idToken("maria-google") }, maria);
  assert.deepEqual(await googleConnectionFor(mine, maria), { scopes: ["openid", "email", DATA_SCOPE] });
  assert.equal(await googleConnectionFor(mine, ivan), null);
  assert.equal(await googleConnectionFor(mine, owner), null);
  const legacy = await createSession({ access_token: "o", expires_in: 3600, scope: "openid" });
  assert.equal(await googleConnectionFor(legacy, owner), null);
  assert.equal(await googleConnectionFor(legacy, maria), null);
});

// RADKO, 28.11: Google was connected, yet novariumai.com had none: the
// cookie lives only on the name of the site where he connected.
test("the connection follows the account to the other name of the site, never to another account", async () => {
  resetGoogleSessionsForTests();
  const mine = await createSession({ access_token: "m", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("maria-google") }, maria);
  // This browser's own cookie: used as it is.
  const own = await accountGoogleSession(mine, maria);
  assert.equal(own.id, mine);
  assert.equal(own.restored, false);
  assert.ok(own.connection.scopes.length > 0);
  // No cookie here (the other name of the site): the account's newest
  // connection, which this browser then keeps.
  const restored = await accountGoogleSession("", maria);
  assert.equal(restored.id, mine);
  assert.equal(restored.restored, true);
  assert.match(googleSessionCookie(restored.id), new RegExp(`^synchron_google_session=${mine}; Path=/; HttpOnly; Secure; SameSite=Lax;`, "u"));
  // Another account's cookie or connection is never used.
  assert.equal(await accountGoogleSession(mine, ivan), null);
  assert.equal(await accountGoogleSession("", ivan), null);
  assert.equal(await accountGoogleSession("", owner), null);
  assert.equal(await accountGoogleSession("", null), null);
  assert.equal(await accountGoogleSession("", { role: "member" }), null);
});

test("an account without a connection is not looked up again for five minutes, unless it connects", async () => {
  resetGoogleSessionsForTests();
  const now = Date.now();
  assert.equal(await accountGoogleSession("", ivan, now), null);
  // Its own new connection is found at once.
  const made = await createSession({ access_token: "i", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("ivan-google") }, ivan);
  assert.equal((await accountGoogleSession("", ivan, now + 1000)).id, made);
  // Another account's new connection does not open the lookup for this one.
  resetGoogleSessionsForTests();
  assert.equal(await accountGoogleSession("", maria, now), null);
  await createSession({ access_token: "o", expires_in: 3600, scope: DATA_SCOPE, id_token:idToken("owner-google") }, owner);
  assert.equal(await accountGoogleSession("", maria, now + 1000), null);
  assert.equal(await accountGoogleSession("", maria, now + 5 * 60_000 + 1), null);
});
