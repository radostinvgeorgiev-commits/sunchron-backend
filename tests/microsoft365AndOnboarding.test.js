import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { afterEach } from "node:test";
import express from "express";
import request from "supertest";
import {
  getM365Config,
  buildM365AuthUrl,
  createM365Session,
  evaluateM365Action,
  exchangeM365Code,
  listM365Messages,
  resetM365SessionsForTests,
  setFirestoreM365SessionStoreForTests,
} from "../src/services/microsoft365ConnectorService.js";
import { createMicrosoft365Router } from "../src/routes/microsoft365Router.js";
import {
  createOnboardingAndStarsService,
  getOnboardingState,
  advanceOnboarding,
  getStarCost,
  canUseCouncil,
  recordCouncilUse,
  _clearOnboarding,
  setOnboardingAndStarsServiceForTests,
} from "../src/services/onboardingAndStarsService.js";

afterEach(async () => {
  setFirestoreM365SessionStoreForTests(null);
  resetM365SessionsForTests();
  setOnboardingAndStarsServiceForTests(null);
});

async function withEnvironment(values, callback) {
  const previous = Object.fromEntries(
    Object.keys(values).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, values);
  try {
    return await callback();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function createFakeDocumentStore() {
  const rows = new Map();
  const keyOf = (collection, id) => `${collection}/${id}`;
  return {
    async get(collection, id) {
      const row = rows.get(keyOf(collection, id));
      return row ? structuredClone(row) : null;
    },
    async set(collection, id, data) {
      rows.set(keyOf(collection, id), structuredClone(data));
    },
    async delete(collection, id) {
      rows.delete(keyOf(collection, id));
    },
  };
}

test("M365 config е fail-closed без MS_CLIENT_ID", () => {
  const cfg = getM365Config({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.failClosed, true);
});

test("M365 строи OAuth URL с тесни scopes", () => {
  const cfg = getM365Config({
    MS_CLIENT_ID: "test-client",
    MS_CLIENT_SECRET: "test-secret",
    MS_REDIRECT_URI: "https://example.com/cb",
  });
  assert.equal(cfg.enabled, true);
  const url = buildM365AuthUrl(cfg, "state123");
  const parsed = new URL(url);
  assert.equal(parsed.hostname, "login.microsoftonline.com");
  assert.ok(parsed.searchParams.get("client_id") === "test-client");
  assert.ok(parsed.searchParams.get("scope").includes("Mail.Read"));
  assert.ok(!parsed.searchParams.get("scope").includes("Mail.Send"));
});

test("M365 политика: четене = allow, запис = confirm", () => {
  assert.equal(evaluateM365Action("read-mail"), "allow");
  assert.equal(evaluateM365Action("read-calendar"), "allow");
  assert.equal(evaluateM365Action("send-mail"), "confirm");
  assert.equal(evaluateM365Action("unknown"), "confirm");
});

test("M365 OAuth обмен + Graph адаптер работят край-до-край", async () => {
  await withEnvironment(
    {
      MS_CLIENT_ID: "m365-client",
      MS_CLIENT_SECRET: "m365-secret",
      MS_TENANT_ID: "common",
      MS_REDIRECT_URI: "https://example.com/api/m365/callback",
      PERSISTENCE_BACKEND: "local",
      NODE_ENV: "test",
    },
    async () => {
      const calls = [];
      const fetchImpl = async (url, options = {}) => {
        const href = String(url);
        calls.push([href, options.method || "GET"]);
        if (href.endsWith("/oauth2/v2.0/token")) {
          assert.match(String(options.body || ""), /grant_type=authorization_code/u);
          return Response.json({
            access_token: "token-123",
            refresh_token: "refresh-123",
            expires_in: 3600,
            token_type: "Bearer",
            scope: "offline_access Mail.Read",
          });
        }
        if (href.includes("/v1.0/me?")) {
          return Response.json({
            id: "m365-user",
            displayName: "Radostin",
            userPrincipalName: "radostin@example.com",
          });
        }
        if (href.includes("/v1.0/me/messages?")) {
          return Response.json({
            value: [
              {
                id: "mail-1",
                subject: "Здравей",
                receivedDateTime: "2026-12-03T10:00:00.000Z",
                from: { emailAddress: { address: "friend@example.com" } },
                isRead: false,
                webLink: "https://outlook.office.com/mail/mail-1",
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${href}`);
      };

      const tokens = await exchangeM365Code("auth-code-1", { fetchImpl });
      const session = await createM365Session(tokens, {
        ownerId: "owner-1",
        fetchImpl,
      });
      const messages = await listM365Messages(session.id, 5, {
        ownerId: "owner-1",
        fetchImpl,
      });

      assert.equal(messages.length, 1);
      assert.equal(messages[0].subject, "Здравей");
      assert.ok(calls.some(([url]) => url.endsWith("/oauth2/v2.0/token")));
      assert.ok(calls.some(([url]) => url.includes("/v1.0/me?")));
      assert.ok(calls.some(([url]) => url.includes("/v1.0/me/messages?")));
    },
  );
});

test("M365 router има реален connect/callback/status/mail flow", async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.owner = { id: "owner-1", role: "member" };
    next();
  });
  app.use(
    "/api/m365",
    createMicrosoft365Router({
      configured: () => true,
      getConfig: () => ({ enabled: true }),
      createState: () => "nonce-1",
      buildAuthUrl: (_cfg, state) =>
        `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=${state}`,
      exchangeCode: async (code) => {
        assert.equal(code, "ok-code");
        return { access_token: "token" };
      },
      createSession: async (_tokens, { ownerId }) => {
        assert.equal(ownerId, "owner-1");
        return { id: "m365-session-1" };
      },
      belongsToOwner: async (id, owner) =>
        id === "m365-session-1" && owner === "owner-1",
      hasSession: async (id) => id === "m365-session-1",
      readSession: async () => ({
        account: { displayName: "Radostin", userPrincipalName: "rad@example.com" },
      }),
      listMessages: async () => [{ id: "m1", subject: "Hello" }],
      listEvents: async () => [{ id: "e1", subject: "Meeting" }],
      listFiles: async () => [{ id: "f1", name: "notes.txt" }],
      disconnectSession: async () => true,
      logError: () => {},
    }),
  );

  const connect = await request(app).get("/api/m365/connect").expect(302);
  assert.match(connect.headers.location, /login\.microsoftonline\.com/u);
  const stateCookie = connect.headers["set-cookie"][0].split(";")[0];

  const callback = await request(app)
    .get("/api/m365/callback?code=ok-code&state=nonce-1")
    .set("Cookie", stateCookie)
    .expect(302);
  assert.equal(callback.headers.location, "/?m365=connected");

  const status = await request(app)
    .get("/api/m365/status")
    .set("Cookie", "synchron_m365_session=m365-session-1")
    .expect(200);
  assert.equal(status.body.connected, true);
  assert.equal(status.body.account.displayName, "Radostin");

  const mail = await request(app)
    .get("/api/m365/mail")
    .set("Cookie", "synchron_m365_session=m365-session-1")
    .expect(200);
  assert.equal(mail.body.messages[0].subject, "Hello");
});

test("3-стъпков онбординг", async () => {
  await _clearOnboarding();
  let state = await getOnboardingState("u1");
  assert.equal(state.step, "welcome");

  state = await advanceOnboarding("u1", "welcome");
  assert.equal(state.step, "first-memory");

  state = await advanceOnboarding("u1", "first-memory");
  assert.equal(state.step, "first-robot");

  state = await advanceOnboarding("u1", "first-robot");
  assert.equal(state.completed, true);
});

test("цена в Звезди", () => {
  assert.equal(getStarCost("economy"), 1);
  assert.equal(getStarCost("strong"), 5);
  assert.equal(getStarCost("council"), 15);
  assert.equal(getStarCost("unknown"), 1);
});

test("Free Tier дневен лимит за Съвета (5)", async () => {
  await _clearOnboarding();
  const before = await canUseCouncil("u1", true);
  assert.equal(before.allowed, true);
  assert.equal(before.remaining, 5);

  for (let i = 0; i < 5; i += 1) {
    await recordCouncilUse("u1");
  }
  const after = await canUseCouncil("u1", true);
  assert.equal(after.allowed, false);
  assert.equal(after.remaining, 0);
});

test("Онбордингът и лимитът за Съвета са устойчиви през различни service инстанции", async () => {
  const documentStore = createFakeDocumentStore();
  const env = {
    ...process.env,
    PERSISTENCE_BACKEND: "firestore",
    GOOGLE_CLOUD_PROJECT: "handy-boulevard-479120-q9",
    FIRESTORE_DATABASE_ID: "(default)",
  };
  const fixedNow = new Date("2026-12-03T12:00:00.000Z");
  const first = createOnboardingAndStarsService({
    env,
    documentStore,
    now: () => new Date(fixedNow),
  });
  const second = createOnboardingAndStarsService({
    env,
    documentStore,
    now: () => new Date(fixedNow),
  });

  await first.advanceOnboarding("owner-1", "welcome");
  const stateFromSecond = await second.getOnboardingState("owner-1");
  assert.equal(stateFromSecond.step, "first-memory");

  for (let i = 0; i < 5; i += 1) {
    await first.recordCouncilUse("owner-1");
  }
  const councilFromSecond = await second.canUseCouncil("owner-1", true);
  assert.equal(councilFromSecond.allowed, false);
  assert.equal(councilFromSecond.remaining, 0);
});

test("M365 route е закачен за всеки signed-in профил", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(
    server,
    /"\/api\/m365",\s*signInFirst\(\),\s*requireOwnerSession,\s*privateApiRateLimiter,\s*microsoft365Router/u,
  );
  assert.match(server, /"\/api\/m365\/callback"/u);
});
