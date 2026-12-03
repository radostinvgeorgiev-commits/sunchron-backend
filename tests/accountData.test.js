import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { readFile } from "node:fs/promises";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createFirestoreMemoryStore } from "../src/services/firestoreMemoryStore.js";
import {
  listAllConversationMessages,
  listConversationSessionIds,
  saveConversationTurn,
  setFirestoreMemoryStoreForTests,
} from "../src/services/memoryService.js";
import {
  saveWorkspaceState,
  setFirestoreWorkspaceStoreForTests,
} from "../src/services/workspaceStateService.js";
import { createFirestoreWorkspaceStore } from "../src/services/firestoreWorkspaceStore.js";

import {
  ACCOUNT_DELETE_PHRASE,
  deleteAccount,
  exportAccountData,
} from "../src/services/accountDataService.js";
import { createAccountRouter } from "../src/routes/accountRouter.js";

const member = {
  id: "uid-1",
  email: "member@example.test",
  role: "member",
  authProvider: "identity-platform",
  memoryOwnerId: "owner-1",
};

test("export contains the member's own data and no system records", async () => {
  const data = await exportAccountData(member, {
    listMemories: async ({ ownerId, includeAutomatic, includeHistory }) => {
      assert.equal(ownerId, "owner-1");
      assert.equal(includeAutomatic, true);
      assert.equal(includeHistory, true);
      return [
        { id: "canonical-project-definition", fact: "NovariumAI е…", source: "system-canonical" },
        { id: "m1", fact: "Обичам кафе.", scope: "personal" },
      ];
    },
    listMessages: async () => [
      { sessionId: "s1", role: "assistant", content: "Здрасти", createdAt: "2026-11-25T10:00:01Z" },
      { sessionId: "s1", role: "user", content: "Здравей", createdAt: "2026-11-25T10:00:00Z" },
    ],
    loadWorkspace: async () => ({ state: { projects: [] } }),
    loadAvatarProfile: async (ownerId) => {
      assert.equal(ownerId, "owner-1");
      return {
        about: "Работя като дизайнер.",
        style: "Отговаряй кратко.",
        updatedAt: "2026-11-25T12:00:00.000Z",
      };
    },
    listSuggestions: async () => [{ id: "x", fact: "f" }],
    listGrants: async ({ subject }) => {
      assert.equal(subject, "uid-1");
      return [{ clientId: "synchron-claude", issuedAt: "2026-11-24", refreshTokenHash: "secret" }];
    },
    usage: async () => ({ plan: "free", remaining: 30, expiresAt: 1 }),
    listProjects: async (ownerId) => {
      assert.equal(ownerId, "owner-1");
      return [{ id: "p1", specialist: "doctor", title: "Дневник", facts: [{ id: "f1", kind: "place", text: "Алергия към пеницилин." }], parts: [{ number: 1, title: "", text: "Днес…" }] }];
    },
    now: () => new Date("2026-11-25T12:00:00Z"),
  });
  assert.deepEqual(data.memories.map((item) => item.id), ["m1"]);
  // Every specialist's project memory is in the copy, with the text of its parts.
  assert.equal(data.projects[0].specialist, "doctor");
  assert.equal(data.projects[0].parts[0].text, "Днес…");
  assert.equal(data.avatarProfile.style, "Отговаряй кратко.");
  assert.equal(data.cognitiveProfileMemory.length, 2);
  assert.equal(data.cognitiveProfileMemory[1].layer, "procedural");
  assert.equal(data.cognitiveProfileMemory[1].kind, "style");
  assert.deepEqual(data.conversations[0].messages.map((item) => item.role), ["user", "assistant"]);
  assert.equal(data.account.email, "member@example.test");
  assert.doesNotMatch(JSON.stringify(data), /secret/u);
  await assert.rejects(exportAccountData({ ...member, role: "owner" }), {
    code: "OWNER_ACCOUNT_PROTECTED",
  });
});

test("a copy whose projects could not be read fails, so it is never silently without them", async () => {
  await assert.rejects(
    exportAccountData(member, {
      listMemories: async () => [],
      listMessages: async () => [],
      loadWorkspace: async () => null,
      listSuggestions: async () => [],
      listGrants: async () => [],
      usage: async () => null,
      listProjects: async () => {
        throw new Error("Firestore timeout on chapter 137");
      },
    }),
    /Firestore timeout/u,
  );
});

test("a copy fails if the avatar profile cannot be read", async () => {
  await assert.rejects(
    exportAccountData(member, {
      listMemories: async () => [],
      listMessages: async () => [],
      loadWorkspace: async () => null,
      listSuggestions: async () => [],
      listGrants: async () => [],
      usage: async () => null,
      listProjects: async () => [],
      loadAvatarProfile: async () => {
        throw new Error("Firestore avatar profile read failed");
      },
    }),
    /avatar profile read failed/u,
  );
});

function deletionDeps(calls, { signIn } = {}) {
  return {
    authClient: () => ({
      auth: {
        signInWithPassword:
          signIn ||
          (async (input) => {
            calls.push(["signIn", input]);
            return { data: { user: { id: "uid-1" }, session: { access_token: "fresh" } }, error: null };
          }),
        deleteAccount: async (token) => (calls.push(["deleteAccount", token]), { data: {}, error: null }),
      },
    }),
    revokeGrants: async (input) => calls.push(["revoke", input]),
    listSuggestions: async () => [{ id: "s1" }],
    dismissSuggestion: async (input) => calls.push(["dismiss", input]),
    clearMemories: async (scope, ownerId) => (calls.push(["memories", scope, ownerId]), 3),
    deleteConversations: async (ownerId) => (calls.push(["conversations", ownerId]), 5),
    deleteWorkspace: async (ownerId) => calls.push(["workspace", ownerId]),
    forgetAvatarLink: async (ownerId) => calls.push(["avatar-link", ownerId]),
    clearTodos: async (ownerId) => calls.push(["todos", ownerId]),
    clearBooks: async (ownerId) => calls.push(["books", ownerId]),
    clearAddons: async (ownerId) => calls.push(["addons", ownerId]),
    clearClaudeWork: async (ownerId) => calls.push(["claude-work", ownerId]),
    forgetAvatarProfile: async (ownerId) => calls.push(["avatar-profile", ownerId]),
    forgetToolSwitches: async (ownerId) => calls.push(["tool-switches", ownerId]),
    disconnectGoogle: async (owner) => calls.push(["google", owner.memoryOwnerId, owner.role]),
    removeShares: async (ownerId) => calls.push(["shares", ownerId]),
    audit: async (event) => calls.push(["audit", event.action]),
  };
}

test("deletion requires the phrase and a fresh password check, then removes everything", async () => {
  const calls = [];
  await assert.rejects(
    deleteAccount(member, { password: "p", confirm: "да" }, deletionDeps(calls)),
    { code: "ACCOUNT_DELETE_NOT_CONFIRMED" },
  );
  await assert.rejects(
    deleteAccount(member, { confirm: ACCOUNT_DELETE_PHRASE }, deletionDeps(calls)),
    { code: "ACCOUNT_DELETE_PASSWORD_REQUIRED" },
  );
  await assert.rejects(
    deleteAccount(
      member,
      { password: "wrong", confirm: ACCOUNT_DELETE_PHRASE },
      deletionDeps(calls, { signIn: async () => ({ data: null, error: new Error("bad") }) }),
    ),
    { code: "ACCOUNT_DELETE_REAUTH_FAILED" },
  );
  assert.equal(calls.length, 0);

  const result = await deleteAccount(
    member,
    { password: "right", confirm: ACCOUNT_DELETE_PHRASE },
    deletionDeps(calls),
  );
  assert.deepEqual(result, { deleted: true, memories: 3, conversations: 5 });
  assert.deepEqual(calls, [
    ["signIn", { email: "member@example.test", password: "right" }],
    ["revoke", { subject: "uid-1" }],
    ["google", "owner-1", "member"],
    ["dismiss", { ownerId: "owner-1", id: "s1" }],
    ["memories", undefined, "owner-1"],
    ["shares", "owner-1"],
    ["conversations", "owner-1"],
    ["workspace", "owner-1"],
    ["avatar-link", "owner-1"],
    ["todos", "owner-1"],
    ["books", "owner-1"],
    ["addons", "owner-1"],
    ["claude-work", "owner-1"],
    ["avatar-profile", "owner-1"],
    ["tool-switches", "owner-1"],
    ["deleteAccount", "fresh"],
    ["audit", "account.delete"],
  ]);
  await assert.rejects(
    deleteAccount({ ...member, role: "owner" }, { password: "x", confirm: ACCOUNT_DELETE_PHRASE }, deletionDeps([])),
    { code: "OWNER_ACCOUNT_PROTECTED" },
  );
});

test("a password for a different account cannot delete this one", async () => {
  await assert.rejects(
    deleteAccount(
      member,
      { password: "p", confirm: ACCOUNT_DELETE_PHRASE },
      deletionDeps([], {
        signIn: async () => ({ data: { user: { id: "someone-else" }, session: { access_token: "t" } }, error: null }),
      }),
    ),
    { code: "ACCOUNT_DELETE_REAUTH_FAILED" },
  );
});

test("account routes download a file and clear the session after deletion", async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.owner = member;
    next();
  });
  app.use(
    "/api/account",
    createAccountRouter({
      exportData: async () => ({ exportedAt: "2026-11-25T12:00:00.000Z", memories: [] }),
      removeAccount: async (owner, input) => {
        assert.equal(owner.id, "uid-1");
        assert.deepEqual(input, { password: "p", confirm: "ИЗТРИЙ", session: null });
        return { deleted: true };
      },
    }),
  );
  const exported = await request(app).get("/api/account/export").expect(200);
  assert.match(exported.headers["content-disposition"], /novarium-data-2026-11-25\.json/u);
  assert.equal(exported.headers["cache-control"], "no-store");
  const deleted = await request(app)
    .post("/api/account/delete")
    .send({ password: "p", confirm: "ИЗТРИЙ" })
    .expect(200);
  assert.match(String(deleted.headers["set-cookie"]), /synchron_user_session=;/u);
});

test("account export downloads every old and new conversation while automatic memory is disabled", async (t) => {
  const documents = createLocalDocumentStore();
  const memoryStore = createFirestoreMemoryStore({ documentStore: documents });
  const workspaceStore = createFirestoreWorkspaceStore({
    documentStore: documents,
  });
  setFirestoreMemoryStoreForTests(memoryStore);
  setFirestoreWorkspaceStoreForTests(workspaceStore);
  t.after(() => {
    setFirestoreMemoryStoreForTests(null);
    setFirestoreWorkspaceStoreForTests(null);
  });

  const ownerId = member.memoryOwnerId;
  const oldMessages = Array.from({ length: 1001 }, (_, index) => ({
    id: `old-export-${String(index).padStart(4, "0")}`,
    data: {
      ownerId,
      sessionId: "old-conversation",
      role: index % 2 ? "assistant" : "user",
      content: `Стар разговор ${index}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    },
  }));
  for (let index = 0; index < oldMessages.length; index += 400) {
    await memoryStore.commitConversationDocuments(
      oldMessages.slice(index, index + 400),
    );
  }
  await saveWorkspaceState(ownerId, {
    preferences: { memoryMode: "disabled" },
  });
  await saveConversationTurn(
    "new-conversation",
    "Нов въпрос",
    "Нов отговор",
    ownerId,
  );

  const app = express();
  app.use((req, _res, next) => {
    req.owner = member;
    next();
  });
  app.use(
    "/api/account",
    createAccountRouter({
      exportData: (identity) =>
        exportAccountData(identity, {
          listMessages: listAllConversationMessages,
          listMemories: async () => [],
          listSuggestions: async () => [],
          listGrants: async () => [],
          usage: async () => ({ plan: "free", remaining: 30 }),
          listProjects: async () => [],
          loadAvatarProfile: async () => ({}),
          now: () => new Date("2026-12-02T13:00:00.000Z"),
        }),
    }),
  );

  const response = await request(app).get("/api/account/export").expect(200);
  assert.match(
    response.headers["content-disposition"],
    /novarium-data-2026-12-02\.json/u,
  );
  assert.equal(response.body.workspace.preferences.memoryMode, "disabled");
  const oldConversation = response.body.conversations.find(
    ({ sessionId }) => sessionId === "old-conversation",
  );
  const newConversation = response.body.conversations.find(
    ({ sessionId }) => sessionId === "new-conversation",
  );
  assert.equal(oldConversation.messages.length, 1001);
  assert.equal(oldConversation.messages[0].content, "Стар разговор 0");
  assert.equal(
    oldConversation.messages.at(-1).content,
    "Стар разговор 1000",
  );
  assert.deepEqual(
    newConversation.messages.map(({ content }) => content),
    ["Нов въпрос", "Нов отговор"],
  );
  assert.equal(newConversation.messages[0].layer, "episodic");
  assert.equal(newConversation.messages[0].kind, "event");
});

test("legal pages are published and linked from registration", async () => {
  const [html, privacy, terms, server] = await Promise.all(
    ["public/index.html", "public/privacy.html", "public/terms.html", "server.js"].map((path) =>
      readFile(new URL(`../${path}`, import.meta.url), "utf8"),
    ),
  );
  assert.match(html, /href="\/terms"/u);
  assert.match(html, /href="\/privacy"/u);
  assert.match(html, /google-site-verification/u);
  assert.match(html, /id="myDataBtn"/u);
  assert.match(privacy, /СИНХРОН Х ЕООД/u);
  assert.match(privacy, /Комисията за защита на личните данни/u);
  assert.match(privacy, /Limited Use/u);
  assert.match(privacy, /api-services-user-data-policy/u);
  assert.match(terms, /чл\. 57, т\. 13/u);
  assert.match(server, /app\.get\("\/privacy"/u);
  assert.match(server, /app\.get\("\/terms"/u);
});

test("deletion finds every conversation of the person, to stop its shared links", async (t) => {
  const documents = createLocalDocumentStore();
  const memoryStore = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests(memoryStore);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = member.memoryOwnerId;
  await saveConversationTurn("first", "Въпрос", "Отговор", ownerId);
  await saveConversationTurn("first", "Още", "Още отговор", ownerId);
  await saveConversationTurn("second", "Друг въпрос", "Друг отговор", ownerId);
  await saveConversationTurn("someone-else", "Чужд", "Чужд отговор", "owner-2");

  assert.deepEqual((await listConversationSessionIds(ownerId)).sort(), ["first", "second"]);
  assert.deepEqual(await listConversationSessionIds("owner-3"), []);
});

function fakeIdToken(authTimeSeconds) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ auth_time: authTimeSeconds })}.sig`;
}

test("people who sign in with Google or GitHub delete with a recent sign-in instead of a password", async () => {
  const nowMs = Date.parse("2026-11-27T22:00:00Z");
  const recent = fakeIdToken(nowMs / 1000 - 60);
  const old = fakeIdToken(nowMs / 1000 - 3600);
  const depsFor = (calls, token, userId = "uid-1") => {
    const deps = deletionDeps(calls, {
      signIn: async () => {
        throw new Error("no password sign-in for external profiles");
      },
    });
    const base = deps.authClient();
    deps.authClient = () => ({
      auth: {
        ...base.auth,
        getUser: async (value) => ({
          data: { user: value === token ? { id: userId } : null },
          error: value === token ? null : new Error("expired"),
        }),
        refreshSession: async () => ({
          data: { session: { access_token: token }, user: { id: userId } },
          error: null,
        }),
      },
    });
    deps.now = () => nowMs;
    return deps;
  };

  const calls = [];
  await deleteAccount(
    member,
    { confirm: ACCOUNT_DELETE_PHRASE, session: { access_token: recent, refresh_token: "r" } },
    depsFor(calls, recent),
  );
  assert.deepEqual(calls.at(-2), ["deleteAccount", recent]);

  const refreshedCalls = [];
  await deleteAccount(
    member,
    { confirm: ACCOUNT_DELETE_PHRASE, session: { access_token: "expired", refresh_token: "r" } },
    depsFor(refreshedCalls, recent),
  );
  assert.deepEqual(refreshedCalls.at(-2), ["deleteAccount", recent]);

  const oldCalls = [];
  await assert.rejects(
    deleteAccount(
      member,
      { confirm: ACCOUNT_DELETE_PHRASE, session: { access_token: old, refresh_token: "r" } },
      depsFor(oldCalls, old),
    ),
    { code: "ACCOUNT_DELETE_SIGN_IN_AGAIN" },
  );
  assert.equal(oldCalls.length, 0);

  const otherCalls = [];
  await assert.rejects(
    deleteAccount(
      member,
      { confirm: ACCOUNT_DELETE_PHRASE, session: { access_token: recent, refresh_token: "r" } },
      depsFor(otherCalls, recent, "someone-else"),
    ),
    { code: "ACCOUNT_DELETE_REAUTH_FAILED" },
  );
  assert.equal(otherCalls.length, 0);
});
