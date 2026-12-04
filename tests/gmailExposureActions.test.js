import assert from "node:assert/strict";
import test from "node:test";

// A connector call that does something in the person's mail keeps the end of
// that use before the request reaches Gmail (gmailExposureService.js), so it
// is there even when the call fails after a letter went out. None of these is
// a real key.
process.env.NODE_ENV = "test";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.GOOGLE_CLIENT_ID = "test-google-client";
process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
process.env.GOOGLE_REDIRECT_URI = "https://novarium.test/api/google/callback";

const { sendMcpAgentMessage } = await import("../src/services/mcpAgentConversationService.js");
const { GOOGLE_BASE_SCOPES, createSession, googleFetch } = await import("../src/services/googleDriveService.js");
const { createMcpRequestHandler, safeMcpError } = await import("../src/services/mcpReadService.js");
const { AuditSafetyError, setFirestoreAuditStoreForTests } = await import("../src/services/permissionService.js");
const { createLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
const { GmailExposureError, createGmailExposureService } = await import("../src/services/gmailExposureService.js");
const { GMAIL_RETENTION_MS, withGmailTurnScope } = await import("../src/services/gmailRetentionService.js");
const { listConversationMessages } = await import("../src/services/memoryService.js");

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const HOUR = 60 * 60 * 1000;
const owner = { id: "owner", login: "owner", displayName: "Радко", role: "owner", memoryOwnerId: "actions-owner" };
const identity = { role: "owner", displayName: "Радко" };
const TWO_LETTERS = "ПРАТИ ДВА МЕЙЛА ДО МЕН";
const ONE_LETTER = "ПРАТИ МЕЙЛ ДО МЕН";

function workspace() {
  return {
    state: {
      activeProjectId: "project-1",
      activeAgentId: "agent-1",
      projects: [{ id: "project-1", name: "Проба", objective: "", run: null }],
      agents: [{ id: "agent-1", name: "NovariumAI", role: "builder", model: "auto", purpose: "", engine: "novarium" }],
    },
  };
}

async function ownGoogle() {
  const claims = Buffer.from(
    JSON.stringify({ sub: "owner-sub", email: "radko@example.com", email_verified: true }),
  ).toString("base64url");
  return createSession(
    { access_token: "stand-in", expires_in: 3600, scope: GOOGLE_BASE_SCOPES.join(" "), id_token: `e30.${claims}.signature` },
    owner,
  );
}

const letter = (message, subject) => ({
  capability: "mail.send",
  action: "mail.send",
  message,
  input: { to: "", toSelf: true, subject, body: `${subject}.` },
});

function connector(googleSessionId, exposure, sessionName) {
  const deps = {
    loadWorkspace: async () => workspace(),
    listMemories: async () => [],
    listMessages: async () => [],
    askAi: async () => assert.fail("the tool's answer is the reply"),
    saveTurn: async () => {},
    createSessionId: () => sessionName,
    getGoogleSession: async () => googleSessionId,
    getGitHubSession: async () => null,
    auditTask: async () => {},
    // The reader's plan for the words; the rest is the real path.
    readWords: async ({ message }) => {
      if (message === TWO_LETTERS) {
        return { type: "requests", requests: [letter(message, "Едно"), letter(message, "Две")] };
      }
      if (message === ONE_LETTER) return { type: "requests", requests: [letter(message, "Едно")] };
      return { type: "none" };
    },
  };
  const handle = createMcpRequestHandler({
    audit: async () => {},
    toolState: async () => "on",
    gmailExposure: () => exposure,
    runAgentConversation: (input) => sendMcpAgentMessage(input, deps),
  });
  return (id, name, args) =>
    handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, "actions-owner", identity);
}

// Prepares the task from the words and confirms it, as the app does.
async function confirmLetters(call, words) {
  const prepared = await call(1, "talk_to_novarium", { message: words });
  assert.equal(prepared.error, undefined, JSON.stringify(prepared.error));
  const { response, sessionId } = prepared.result.structuredContent;
  const id = response.match(/Потвърждавам NovariumAI задача: ([0-9a-f-]{36})/u)?.[1];
  assert.ok(id, response);
  return call(2, "talk_to_novarium", { message: `Потвърждавам NovariumAI задача: ${id}`, sessionId });
}

test("a confirmed task that sent one letter and then failed keeps the end, and what the app saves next is marked", async (t) => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: () => Date.now() });
  const sends = [];
  const keptBeforeSend = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    if (String(url) === `${GMAIL}/messages/send`) {
      // The end is already kept when the letter goes out.
      keptBeforeSend.push((await exposure.exportAll("actions-owner")).ends.length);
      sends.push(JSON.parse(options.body || "{}"));
      if (sends.length === 1) return Response.json({ id: "sent-1", threadId: "thread-1" });
      return Response.json({ error: { status: "PERMISSION_DENIED", message: "nope" } }, { status: 403 });
    }
    return Response.json({ error: "not in this test" }, { status: 500 });
  });
  const call = connector(await ownGoogle(), exposure, "mcp-actions-partial");

  const before = Date.now();
  const confirmed = await confirmLetters(call, TWO_LETTERS);
  assert.equal(sends.length, 2);
  assert.deepEqual(keptBeforeSend, [1, 1]);
  assert.equal(confirmed.error?.data?.code, "TASK_WRITE_PARTIAL");
  assert.match(confirmed.error.message, /1 от 2 операции са успешни/u);

  const ends = (await exposure.exportAll("actions-owner")).ends.map((end) => Date.parse(end));
  assert.equal(ends.length, 1);
  assert.ok(ends[0] >= Math.floor((before + GMAIL_RETENTION_MS) / HOUR) * HOUR);
  assert.ok(ends[0] <= Date.now() + GMAIL_RETENTION_MS);

  // The app now saves its conversation, which holds the letter: marked.
  const saved = await call(3, "save_conversation", {
    source: "claude",
    messages: [{ role: "assistant", content: "Изпратих първото писмо: Едно." }],
  });
  assert.equal(saved.error, undefined, JSON.stringify(saved.error));
  const { sessionId, keptUntil } = saved.result.structuredContent;
  assert.equal(keptUntil, new Date(ends[0]).toISOString());
  const [stored] = await listConversationMessages(sessionId, 20, "actions-owner", { carryGmail: false });
  assert.equal(stored.gmailDerived, true);
  assert.equal(stored.gmailExpiresAt, new Date(ends[0]).toISOString());
});

test("when the end of a use of the mail cannot be kept, nothing reaches Gmail and the app is told so", async (t) => {
  const exposure = createGmailExposureService({
    store: {
      ...createLocalDocumentStore(),
      set: async () => {
        throw Object.assign(new Error("Firestore down"), { status: 503 });
      },
    },
    now: () => Date.now(),
  });
  const sends = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    if (String(url).startsWith(GMAIL)) sends.push(JSON.parse(options.body || "{}"));
    return Response.json({ id: "sent-1", threadId: "thread-1" });
  });
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });
  const call = connector(await ownGoogle(), exposure, "mcp-actions-unkept");

  const confirmed = await confirmLetters(call, ONE_LETTER);
  assert.equal(sends.length, 0, "no request reached Gmail");
  assert.equal(confirmed.error?.data?.code, "TASK_WRITE_FAILED");
  assert.match(confirmed.error.message, /^Нито една подготвена промяна не беше изпълнена\./u);
  assert.match(confirmed.error.message, /не я отвори и не направи нищо в нея/u);
});

test("a send whose result could not be written down is told as maybe done, and its end is kept", async (t) => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: () => Date.now() });
  const sends = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    if (String(url) === `${GMAIL}/messages/send`) {
      sends.push(JSON.parse(options.body || "{}"));
      return Response.json({ id: "sent-1", threadId: "thread-1" });
    }
    return Response.json({ error: "not in this test" }, { status: 500 });
  });
  // The audit's last line (the outcome) cannot be written.
  setFirestoreAuditStoreForTests({
    async saveAuditEntry(_id, entry) {
      if (entry.phase === "outcome") throw new Error("Firestore audit down");
    },
    async listAuditEntries() {
      return [];
    },
  });
  t.after(() => setFirestoreAuditStoreForTests(null));
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });
  const call = connector(await ownGoogle(), exposure, "mcp-actions-uncertain");

  const confirmed = await confirmLetters(call, ONE_LETTER);
  assert.equal(sends.length, 1, "the letter went out");
  assert.equal(confirmed.error?.data?.code, "TASK_WRITE_UNCERTAIN");
  assert.equal(
    confirmed.error.message,
    "Подготвената промяна може да е изпълнена, но резултатът ѝ не можа да се запише. Провери я, преди да я повториш.",
  );
  assert.equal((await exposure.exportAll("actions-owner")).ends.length, 1);
});

test("an audit error on the connector says what it is, also that an action may already be done", () => {
  const maybeDone = safeMcpError(
    new AuditSafetyError(
      "Действието може да е извършено, но крайният журнал не можа да бъде записан. Не го повтаряй автоматично.",
      "AUDIT_OUTCOME_UNCERTAIN",
      502,
    ),
  );
  assert.equal(maybeDone.code, -32000);
  assert.equal(maybeDone.data.code, "AUDIT_OUTCOME_UNCERTAIN");
  assert.match(maybeDone.message, /може да е извършено/u);
  const notStarted = safeMcpError(
    new AuditSafetyError("Журналът не е достъпен. Действието не беше стартирано.", "AUDIT_UNAVAILABLE", 503),
  );
  assert.match(notStarted.message, /не беше стартирано/u);
});

test("one connector call keeps the end once, before its first request to Gmail; outside a connector call nothing is kept", async (t) => {
  const START = Date.UTC(2026, 11, 5, 10, 0);
  const base = createLocalDocumentStore();
  const writes = [];
  const exposure = createGmailExposureService({
    store: { ...base, set: async (...args) => (writes.push(args), base.set(...args)) },
    now: () => START,
  });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    seen.push({ url: String(url), kept: writes.length });
    return Response.json({ messages: [] });
  });
  const googleSessionId = await ownGoogle();

  await withGmailTurnScope(() =>
    exposure.guardCall("once-owner", async () => {
      await googleFetch(googleSessionId, `${GMAIL}/messages?maxResults=1`);
      await googleFetch(googleSessionId, `${GMAIL}/messages?maxResults=2`);
      // A request to another Google service keeps nothing.
      await googleFetch(googleSessionId, "https://www.googleapis.com/drive/v3/files");
    }),
  );
  assert.deepEqual(seen.map(({ kept }) => kept), [1, 1, 1]);
  assert.equal(writes.length, 1, "one write for the call");
  assert.deepEqual((await exposure.exportAll("once-owner")).ends, [new Date(START + GMAIL_RETENTION_MS).toISOString()]);

  // The site's own chat is not an app of the person: it keeps no end here.
  await withGmailTurnScope(() => googleFetch(googleSessionId, `${GMAIL}/messages?maxResults=1`));
  assert.equal(writes.length, 1);

  // When the end cannot be kept, the request is not made.
  const unwritable = createGmailExposureService({
    store: {
      ...createLocalDocumentStore(),
      set: async () => {
        throw Object.assign(new Error("Firestore down"), { status: 503 });
      },
    },
    now: () => START,
  });
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });
  const requestsBefore = seen.length;
  await assert.rejects(
    withGmailTurnScope(() =>
      unwritable.guardCall("unkept-owner", () => googleFetch(googleSessionId, `${GMAIL}/messages/send`, { method: "POST" })),
    ),
    (error) => error instanceof GmailExposureError && /не я отвори и не направи нищо в нея/u.test(error.message),
  );
  assert.equal(seen.length, requestsBefore);
});
