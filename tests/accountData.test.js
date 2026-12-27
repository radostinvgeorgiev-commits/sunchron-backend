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
  listConversationSessionsSharedWithOthers,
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

// Every reader of the copy, each returning nothing, so a test sets only the
// parts it checks and no real database is reached.
function emptyExportDeps() {
  return {
    listMemories: async () => [],
    listMessages: async () => [],
    loadWorkspace: async () => null,
    listSuggestions: async () => [],
    listGrants: async () => [],
    readPlan: async () => null,
    listProjects: async () => [],
    loadAvatarProfile: async () => ({}),
    listReminders: async () => [],
    listTasks: async () => [],
    listTaskRuns: async () => [],
    listKnowledgeFiles: async () => [],
    readLibrary: async () => null,
    listRoutines: async () => [],
    listPersonalSkills: async () => [],
    readDailyQuiz: async () => null,
    listCouncilRequests: async () => [],
    listArchiveKnowledge: async () => [],
    listTodos: async () => [],
    listAddons: async () => ({ addons: [], submitted: [] }),
    readAvatarLink: async () => null,
    listClaudeWorkFiles: async () => [],
    readToolSwitches: async () => ({ off: [], updatedAt: null }),
    readDriveFolder: async () => null,
    listMedia: async () => null,
    readEarlyAccess: async () => null,
    listContactMessages: async () => [],
    readSignInAccess: async () => null,
    listActiveDays: async () => [],
    listActionLog: async () => [],
    listSharedSessions: async () => [],
    listDirectMessages: async () => ({ handle: null, person: null, messages: [] }),
  };
}

// The readers whose failure fails the whole copy, so it is never silently
// missing a part. Workspace and suggestions are allowed to be missing.
const REQUIRED_EXPORT_READERS = Object.keys(emptyExportDeps()).filter(
  (name) => !["loadWorkspace", "listSuggestions", "listSharedSessions"].includes(name),
);

test("export contains the member's own data and no system records", async () => {
  const seen = {};
  const data = await exportAccountData(member, {
    ...emptyExportDeps(),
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
    listGrants: async ({ subject, memoryOwnerId }) => {
      assert.equal(subject, "uid-1");
      assert.equal(memoryOwnerId, "owner-1");
      return [{ clientId: "synchron-claude", issuedAt: "2026-11-24", refreshTokenHash: "secret" }];
    },
    readPlan: async (owner) => {
      assert.equal(owner, member);
      return { plan: "free", remaining: 30, expiresAt: 1, receipts: [], usage: [], dailyCounts: [] };
    },
    listProjects: async (ownerId) => {
      assert.equal(ownerId, "owner-1");
      return [{ id: "p1", specialist: "doctor", title: "Дневник", facts: [{ id: "f1", kind: "place", text: "Алергия към пеницилин." }], parts: [{ number: 1, title: "", text: "Днес…" }] }];
    },
    listPersonalSkills: async (ownerId) => ((seen.personalSkills = ownerId), [{ id: "job-1", status: "completed", input: { note: "synthetic" }, result: { artifacts: [{ filename: "report.csv", base64: "c3ludGhldGlj" }] } }]),
    listTodos: async (ownerId) => ((seen.todos = ownerId), [{ id: "t1", text: "Купи мляко", done: false }]),
    listMedia: async (owner) => ((seen.media = owner), { videos: [{ id: "v1", title: "Моето видео" }] }),
    readEarlyAccess: async (email) => ((seen.earlyAccess = email), null),
    listContactMessages: async (email) => ((seen.contact = email), [{ ticket: "N-1", message: "Здравейте" }]),
    readSignInAccess: async (owner) => ((seen.signIn = owner), { signIn: [], emailApproval: null }),
    listActiveDays: async (userId) => ((seen.activeDays = userId), ["2026-11-25"]),
    listActionLog: async (ids) => ((seen.actionLog = ids), [{ action: "memory.write", timestamp: "2026-11-25T10:00:00Z" }]),
    listDirectMessages: async (owner) => ((seen.directMessages = owner), { handle: "u_1", person: { name: "Член" }, messages: [{ id: "d1", sentByMe: true, body: "Здрасти" }] }),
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
  assert.deepEqual(data.connections, [
    {
      clientId: "synchron-claude",
      clientName: null,
      scopes: [],
      issuedAt: "2026-11-24",
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
      status: null,
    },
  ]);
  // The plan comes with its receipts, usage records and daily counts.
  assert.deepEqual(Object.keys(data.plan), ["plan", "remaining", "expiresAt", "receipts", "usage", "dailyCounts"]);
  assert.equal(data.todos[0].text, "Купи мляко");
  assert.equal(data.personalSkills[0].result.artifacts[0].filename, "report.csv");
  assert.equal(seen.personalSkills, "owner-1");
  assert.equal(data.media.videos[0].title, "Моето видео");
  assert.equal(data.contactMessages[0].ticket, "N-1");
  assert.deepEqual(data.activeDays, ["2026-11-25"]);
  assert.equal(data.actionLog[0].action, "memory.write");
  assert.equal(data.directMessages.messages[0].body, "Здрасти");
  assert.equal(seen.directMessages, member);
  // Readers get the owner id, the identity or the account's own email.
  assert.equal(seen.todos, "owner-1");
  assert.equal(seen.media, member);
  assert.equal(seen.earlyAccess, "member@example.test");
  assert.equal(seen.contact, "member@example.test");
  assert.equal(seen.signIn, member);
  assert.equal(seen.activeDays, "uid-1");
  // The action log is read under the person's ids and saved chats.
  assert.deepEqual(seen.actionLog.ownerIds, ["owner-1"]);
  assert.deepEqual(seen.actionLog.actors, ["uid-1"]);
  assert.ok(seen.actionLog.sessionIds.includes("s1"));
  assert.ok(seen.actionLog.sessionIds.includes("owner-1"));
  await assert.rejects(exportAccountData({ ...member, role: "owner" }), {
    code: "OWNER_ACCOUNT_PROTECTED",
  });
});

test("a copy whose projects could not be read fails, so it is never silently without them", async () => {
  await assert.rejects(
    exportAccountData(member, {
      ...emptyExportDeps(),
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
      ...emptyExportDeps(),
      loadAvatarProfile: async () => {
        throw new Error("Firestore avatar profile read failed");
      },
    }),
    /avatar profile read failed/u,
  );
});

test("a copy fails when any of its required parts cannot be read", async () => {
  for (const name of REQUIRED_EXPORT_READERS) {
    await assert.rejects(
      exportAccountData(member, {
        ...emptyExportDeps(),
        [name]: async () => {
          throw new Error(`read failed: ${name}`);
        },
      }),
      new RegExp(`read failed: ${name}`, "u"),
      name,
    );
  }
  // Workspace and suggestions may be missing; the copy still comes.
  const data = await exportAccountData(member, {
    ...emptyExportDeps(),
    loadWorkspace: async () => {
      throw new Error("workspace");
    },
    listSuggestions: async () => {
      throw new Error("suggestions");
    },
  });
  assert.equal(data.workspace, null);
  assert.deepEqual(data.memorySuggestions, []);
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
    deleteGrants: async (input) => calls.push(["grants", input]),
    deleteSuggestions: async (ownerId) => calls.push(["suggestions", ownerId]),
    listSessionIds: async (ownerId) => (calls.push(["session-ids", ownerId]), ["chat-1", "chat-2"]),
    listSharedSessions: async (ownerId, sessionIds) => (calls.push(["shared-chats", ownerId, sessionIds]), []),
    clearMemories: async (scope, ownerId) => (calls.push(["memories", scope, ownerId]), 3),
    deleteConversations: async (ownerId) => (calls.push(["conversations", ownerId]), 5),
    deleteWorkspace: async (ownerId) => calls.push(["workspace", ownerId]),
    forgetAvatarLink: async (ownerId) => calls.push(["avatar-link", ownerId]),
    clearTodos: async (ownerId) => calls.push(["todos", ownerId]),
    clearBooks: async (ownerId) => calls.push(["books", ownerId]),
    clearAddons: async (ownerId) => calls.push(["addons", ownerId]),
    clearClaudeWork: async (ownerId) => calls.push(["claude-work", ownerId]),
    forgetAvatarProfile: async (ownerId) => calls.push(["avatar-profile", ownerId]),
    forgetDriveFolder: async (ownerId) => calls.push(["drive-folder", ownerId]),
    forgetToolSwitches: async (ownerId) => calls.push(["tool-switches", ownerId]),
    disconnectGoogle: async (owner) => calls.push(["google", owner.memoryOwnerId, owner.role]),
    removeShares: async (ownerId, sessionIds) => calls.push(["shares", ownerId, sessionIds]),
    clearReminders: async (ownerId) => calls.push(["reminders", ownerId]),
    clearTaskList: async (ownerId) => calls.push(["tasks", ownerId]),
    clearTaskRunList: async (ownerId) => calls.push(["task-runs", ownerId]),
    clearKnowledgeFiles: async (ownerId) => calls.push(["knowledge-files", ownerId]),
    clearLibrary: async (ownerId) => calls.push(["library", ownerId]),
    clearRoutines: async (ownerId) => calls.push(["routines", ownerId]),
    clearPersonalSkills: async (ownerId) => calls.push(["personal-skills", ownerId]),
    clearDailyQuiz: async (ownerId) => calls.push(["daily-quiz", ownerId]),
    clearCouncilRequests: async (ownerId) => calls.push(["council", ownerId]),
    clearPushTokens: async (owner) => calls.push(["push-tokens", owner.email]),
    forgetChatPerson: async (owner) => calls.push(["people-list", owner.email]),
    clearArchiveKnowledge: async (ownerId) => calls.push(["archive-knowledge", ownerId]),
    purgeMedia: async (owner) => calls.push(["media", owner.id]),
    deleteEarlyAccess: async (email) => calls.push(["early-access", email]),
    deleteContactMessages: async (email) => calls.push(["contact", email]),
    forgetActiveDays: async (userId) => calls.push(["active-days", userId]),
    clearPlanData: async (owner) => calls.push(["plan", owner.memoryOwnerId]),
    deleteActionLog: async (ids) => calls.push(["action-log", ids]),
    forgetSignInAccess: async (owner) => calls.push(["sign-in-access", owner.id]),
    audit: async (event) => calls.push(["audit", event]),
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
    ["personal-skills", "owner-1"],
    ["revoke", { subject: "uid-1" }],
    ["grants", { subject: "uid-1", memoryOwnerId: "owner-1" }],
    ["google", "owner-1", "member"],
    ["suggestions", "owner-1"],
    ["session-ids", "owner-1"],
    ["shared-chats", "owner-1", ["chat-1", "chat-2"]],
    [
      "action-log",
      {
        ownerIds: ["owner-1"],
        sessionIds: ["owner-1", "gmail-panel:owner-1", "uid-1", "chat-1", "chat-2"],
        actors: ["uid-1"],
      },
    ],
    ["memories", undefined, "owner-1"],
    ["shares", "owner-1", ["chat-1", "chat-2"]],
    ["conversations", "owner-1"],
    ["workspace", "owner-1"],
    ["avatar-link", "owner-1"],
    ["todos", "owner-1"],
    ["books", "owner-1"],
    ["addons", "owner-1"],
    ["claude-work", "owner-1"],
    ["avatar-profile", "owner-1"],
    ["drive-folder", "owner-1"],
    ["tool-switches", "owner-1"],
    ["reminders", "owner-1"],
    ["tasks", "owner-1"],
    ["task-runs", "owner-1"],
    ["knowledge-files", "owner-1"],
    ["library", "owner-1"],
    ["routines", "owner-1"],
    ["daily-quiz", "owner-1"],
    ["council", "owner-1"],
    ["push-tokens", "member@example.test"],
    ["people-list", "member@example.test"],
    ["archive-knowledge", "owner-1"],
    ["media", "uid-1"],
    ["early-access", "member@example.test"],
    ["contact", "member@example.test"],
    ["active-days", "uid-1"],
    ["plan", "owner-1"],
    [
      "action-log",
      {
        ownerIds: ["owner-1"],
        sessionIds: ["owner-1", "gmail-panel:owner-1", "uid-1", "chat-1", "chat-2"],
        actors: ["uid-1"],
      },
    ],
    ["sign-in-access", "uid-1"],
    ["deleteAccount", "fresh"],
    [
      "audit",
      {
        actor: "novarium-account",
        action: "account.delete",
        capability: "account.manage",
        decision: "confirmed",
        outcome: "succeeded",
        resource: "account",
        details: "self_service",
      },
    ],
  ]);
  // The record of the deletion holds no id or email of the person.
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /uid-1|owner-1|member@/u);
  await assert.rejects(
    deleteAccount({ ...member, role: "owner" }, { password: "x", confirm: ACCOUNT_DELETE_PHRASE }, deletionDeps([])),
    { code: "OWNER_ACCOUNT_PROTECTED" },
  );
});

test("a data step that fails stops the deletion before the sign-in goes, so it can be retried", async () => {
  for (const step of ["purgeMedia", "forgetChatPerson", "clearPlanData", "deleteActionLog", "forgetSignInAccess", "deleteContactMessages"]) {
    const calls = [];
    const deps = deletionDeps(calls);
    deps[step] = async () => {
      throw new Error(`store down: ${step}`);
    };
    await assert.rejects(
      deleteAccount(member, { password: "right", confirm: ACCOUNT_DELETE_PHRASE }, deps),
      new RegExp(`store down: ${step}`, "u"),
    );
    assert.equal(calls.some(([name]) => name === "deleteAccount"), false, step);
    assert.equal(calls.some(([name]) => name === "audit"), false, step);
  }
});

test("a sign-in profile that cannot be removed gives the person's sign-in access back, so they can try again", async () => {
  for (const failure of ["answer", "throw", "restore fails"]) {
    const calls = [];
    const deps = deletionDeps(calls);
    const client = deps.authClient();
    client.auth.deleteAccount =
      failure === "throw"
        ? async () => {
            throw new Error("identity toolkit down");
          }
        : async () => ({ data: null, error: new Error("identity toolkit down") });
    deps.authClient = () => client;
    deps.restoreSignInAccess = async (owner) => {
      calls.push(["restore-access", owner.id]);
      if (failure === "restore fails") throw new Error("store down for member@example.test");
    };
    const original = console.error;
    const lines = [];
    console.error = (...args) => lines.push(args.map((value) => String(value)).join(" "));
    try {
      await assert.rejects(
        deleteAccount(member, { password: "right", confirm: ACCOUNT_DELETE_PHRASE }, deps),
        { code: "ACCOUNT_DELETE_INCOMPLETE", status: 503 },
      );
    } finally {
      console.error = original;
    }
    const names = calls.map(([name]) => name);
    assert.ok(names.indexOf("sign-in-access") < names.indexOf("restore-access"), failure);
    assert.deepEqual(calls.find(([name]) => name === "restore-access"), ["restore-access", "uid-1"]);
    assert.equal(names.includes("audit"), false, failure);
    assert.equal(lines.join("\n").includes("member@example.test"), false, failure);
  }

  // A removed sign-in profile never gets its access back.
  const calls = [];
  const deps = deletionDeps(calls);
  deps.restoreSignInAccess = async () => calls.push(["restore-access"]);
  await deleteAccount(member, { password: "right", confirm: ACCOUNT_DELETE_PHRASE }, deps);
  assert.equal(calls.some(([name]) => name === "restore-access"), false);
});

test("a sign-in profile already gone counts as removed, and gets no access back", async () => {
  // Two tries at once: the other one removed the profile first.
  const calls = [];
  const deps = deletionDeps(calls);
  const client = deps.authClient();
  const gone = Object.assign(new Error("Identity Platform request failed."), { upstreamCode: "USER_NOT_FOUND" });
  client.auth.deleteAccount = async () => ({ data: null, error: gone });
  deps.authClient = () => client;
  deps.restoreSignInAccess = async () => calls.push(["restore-access"]);
  const result = await deleteAccount(member, { password: "right", confirm: ACCOUNT_DELETE_PHRASE }, deps);
  assert.equal(result.deleted, true);
  assert.equal(calls.some(([name]) => name === "restore-access"), false);
  assert.ok(calls.some(([name]) => name === "audit"));
});

test("access records that could be removed only in part are given back before the error", async () => {
  const calls = [];
  const deps = deletionDeps(calls);
  let profileRemoved = false;
  const client = deps.authClient();
  client.auth.deleteAccount = async () => {
    profileRemoved = true;
    return { data: { deleted: true }, error: null };
  };
  deps.authClient = () => client;
  deps.forgetSignInAccess = async () => {
    calls.push(["sign-in-access"]);
    throw Object.assign(new Error("store down"), { code: "TESTER_ACCESS_PERSISTENCE_FAILED", status: 503 });
  };
  deps.restoreSignInAccess = async (owner) => calls.push(["restore-access", owner.id]);
  await assert.rejects(
    deleteAccount(member, { password: "right", confirm: ACCOUNT_DELETE_PHRASE }, deps),
    { code: "TESTER_ACCESS_PERSISTENCE_FAILED" },
  );
  assert.deepEqual(calls.slice(-2), [["sign-in-access"], ["restore-access", "uid-1"]]);
  assert.equal(profileRemoved, false, "the sign-in profile stays for the next try");
});

test("a chat another account also saved messages under keeps its log entries", async () => {
  // Deletion: the shared chat's entries are neither deleted early nor at the end.
  const calls = [];
  const deps = deletionDeps(calls);
  deps.listSharedSessions = async (ownerId, sessionIds) => {
    calls.push(["shared-chats", ownerId, sessionIds]);
    return ["chat-2"];
  };
  await deleteAccount(member, { password: "right", confirm: ACCOUNT_DELETE_PHRASE }, deps);
  const logCalls = calls.filter(([name]) => name === "action-log");
  assert.equal(logCalls.length, 2);
  for (const [, ids] of logCalls) {
    assert.deepEqual(ids.sessionIds, ["owner-1", "gmail-panel:owner-1", "uid-1", "chat-1"]);
  }
  // The first one runs before the chats are deleted, so a retry still finds them.
  const names = calls.map(([name]) => name);
  assert.ok(names.indexOf("action-log") < names.indexOf("conversations"));
  // The share links of both chats still stop: they are the person's own.
  assert.deepEqual(calls.find(([name]) => name === "shares")[2], ["chat-1", "chat-2"]);

  // Copy: the shared chat's entries are not in it either.
  const seen = {};
  await exportAccountData(member, {
    ...emptyExportDeps(),
    listMessages: async () => [
      { sessionId: "chat-1", role: "user", content: "a", createdAt: "2026-11-25T10:00:00Z" },
      { sessionId: "chat-2", role: "user", content: "b", createdAt: "2026-11-25T10:00:01Z" },
    ],
    listSharedSessions: async (ownerId, sessionIds) => {
      seen.shared = [ownerId, sessionIds];
      return ["chat-2"];
    },
    listActionLog: async (ids) => ((seen.ids = ids), []),
  });
  assert.deepEqual(seen.shared, ["owner-1", ["chat-1", "chat-2"]]);
  assert.deepEqual(seen.ids.sessionIds, ["owner-1", "gmail-panel:owner-1", "uid-1", "chat-1"]);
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
          ...emptyExportDeps(),
          listMessages: listAllConversationMessages,
          loadWorkspace: undefined,
          readPlan: async () => ({ plan: "free", remaining: 30 }),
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

test("a chat number that another account also saved messages under is found", async (t) => {
  const documents = createLocalDocumentStore();
  const memoryStore = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests(memoryStore);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = member.memoryOwnerId;
  await saveConversationTurn("mine", "Въпрос", "Отговор", ownerId);
  // More than a page of the person's messages, and the other account's one
  // last in id order, so it is found only on the second page.
  for (let index = 0; index < 130; index += 1) {
    await saveConversationTurn("one-browser", `Въпрос ${index}`, "Отговор", ownerId);
  }
  await documents.set("synchron-conversation-memory-v1", "zzzzzzzz-other-account", {
    ownerId: "owner-2",
    sessionId: "one-browser",
    role: "user",
    content: "Чужд въпрос",
    createdAt: "2026-12-01T10:00:00.000Z",
  });

  assert.deepEqual(
    await listConversationSessionsSharedWithOthers(ownerId, ["mine", "one-browser", "mine", ""]),
    ["one-browser"],
  );
  assert.deepEqual(await listConversationSessionsSharedWithOthers("owner-2", ["one-browser"]), ["one-browser"]);
  assert.deepEqual(await listConversationSessionsSharedWithOthers(ownerId, []), []);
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
