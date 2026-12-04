import assert from "node:assert/strict";
import test from "node:test";

import {
  GMAIL_RETENTION_MS,
  carryGmailData,
  gmailDataInThisTurn,
  gmailDataReadThisTurn,
  gmailFieldsForThisTurn,
  markGmailDataRead,
  runInGmailTurnScope,
} from "../src/services/gmailRetentionService.js";
import { createFirestoreMemoryStore } from "../src/services/firestoreMemoryStore.js";
import {
  listConversationMessages,
  saveConversationTurn,
  setFirestoreMemoryStoreForTests,
} from "../src/services/memoryService.js";
import { loadProjectConversationContext } from "../src/services/projectConversationContextService.js";
import { sendMcpAgentMessage } from "../src/services/mcpAgentConversationService.js";

const DAY = 24 * 60 * 60 * 1000;

// A small in-memory stand-in for the Firestore document store.
function fakeDocumentStore() {
  const rows = new Map();
  return {
    rows,
    async queryEqual(_collection, field, value, limit, { startAfterId } = {}) {
      const all = [...rows.values()]
        .filter((document) => document.data?.[field] === value)
        .sort((left, right) => left.id.localeCompare(right.id));
      const start = startAfterId ? all.findIndex(({ id }) => id === startAfterId) + 1 : 0;
      return all.slice(start, start + limit);
    },
    async query(_collection, { filters, limit }) {
      const [{ field, value }] = filters;
      return [...rows.values()]
        .filter((document) => {
          const stored = document.data?.[field];
          return stored instanceof Date && stored.getTime() <= value.getTime();
        })
        .slice(0, limit);
    },
    async commitOperations(operations) {
      for (const operation of operations) {
        if (operation.type === "delete") rows.delete(operation.id);
        else rows.set(operation.id, { id: operation.id, data: operation.data });
      }
    },
  };
}

function withMemoryStore(t) {
  const documents = fakeDocumentStore();
  const store = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests(store);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  return { documents, store };
}

const replies = (documents, sessionId) =>
  [...documents.rows.values()]
    .map(({ data }) => data)
    .filter((data) => data.sessionId === sessionId && data.role === "assistant")
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));

// Saves one turn the way the chat does: one request, one scope.
const turn = (work) => runInGmailTurnScope(work);

test("a request carries the earliest end of the Gmail replies it read back", async () => {
  const now = Date.parse("2026-12-04T10:00:00.000Z");
  const mail = (days) => ({ gmailDerived: true, gmailExpiresAt: new Date(now + days * DAY) });

  // Outside a request nothing is carried.
  assert.equal(carryGmailData([mail(10)], now), false);
  assert.equal(gmailFieldsForThisTurn(now), null);
  assert.equal(gmailDataInThisTurn(), false);

  await turn(async () => {
    assert.equal(carryGmailData([{ role: "user" }, { role: "assistant" }], now), false);
    assert.equal(gmailFieldsForThisTurn(now), null, "nothing from Gmail: no mark");
    assert.equal(gmailDataInThisTurn(), false);
  });

  await turn(async () => {
    const carried = carryGmailData(
      [
        mail(20),
        { gmailDerived: true, gmailExpiresAt: new Date(now - 1) },
        { gmailDerived: true },
        { role: "user", content: "кое е спешно?" },
        // A date read back from Firestore is text.
        { gmailDerived: true, gmailExpiresAt: new Date(now + 10 * DAY).toISOString() },
      ],
      now,
    );
    assert.equal(carried, true);
    assert.equal(gmailDataReadThisTurn(), false, "nothing was read from Gmail itself");
    assert.equal(gmailDataInThisTurn(), true);
    assert.deepEqual(gmailFieldsForThisTurn(now), {
      gmailDerived: true,
      gmailExpiresAt: new Date(now + 10 * DAY),
    });
    // A later read in the same request never makes it longer.
    carryGmailData([mail(25)], now);
    assert.equal(gmailFieldsForThisTurn(now).gmailExpiresAt.getTime(), now + 10 * DAY);
  });

  await turn(async () => {
    // A fresh read keeps 30 days; with an older reply in the input, the
    // older end wins.
    markGmailDataRead();
    assert.equal(gmailFieldsForThisTurn(now).gmailExpiresAt.getTime(), now + GMAIL_RETENTION_MS);
    carryGmailData([mail(3)], now);
    assert.equal(gmailFieldsForThisTurn(now).gmailExpiresAt.getTime(), now + 3 * DAY);
  });
});

test("a follow-up reply in a conversation that read Gmail ends with the Gmail reply and goes with it", async (t) => {
  const { documents, store } = withMemoryStore(t);

  await turn(async () => {
    markGmailDataRead();
    await saveConversationTurn("s-mail", "покажи пощата ми", "Писмо от Иван: среща утре", "owner-1");
  });
  // The next question reads the conversation back, as the chat does.
  await turn(async () => {
    const history = await listConversationMessages("s-mail", undefined, "owner-1");
    const reply = history.find((message) => message.role === "assistant");
    assert.equal(reply.gmailDerived, true);
    assert.equal(typeof reply.gmailExpiresAt, "string");
    assert.equal(history.find((message) => message.role === "user").gmailDerived, undefined);
    assert.equal(gmailDataInThisTurn(), true);
    await saveConversationTurn("s-mail", "кое е спешно?", "Писмото от Иван е за утре.", "owner-1");
  });
  // A conversation with no Gmail reply stays unmarked.
  await turn(async () => {
    await listConversationMessages("s-plain", undefined, "owner-1");
    await saveConversationTurn("s-plain", "здрасти", "Здравей!", "owner-1");
  });

  const [first, followUp] = replies(documents, "s-mail");
  assert.equal(first.gmailDerived, true);
  assert.equal(followUp.gmailDerived, true);
  assert.equal(followUp.gmailExpiresAt.getTime(), first.gmailExpiresAt.getTime(), "never a fresh 30 days");
  const [plain] = replies(documents, "s-plain");
  assert.equal(plain.gmailDerived, undefined);
  assert.equal(plain.gmailExpiresAt, undefined);

  // When the 30 days end, both go; the person's own words and other chats stay.
  const swept = await store.deleteExpiredGmailConversationDocuments(first.gmailExpiresAt.getTime());
  assert.equal(swept.deleted, 2);
  assert.deepEqual(replies(documents, "s-mail"), []);
  assert.equal(replies(documents, "s-plain").length, 1);
  assert.equal(
    [...documents.rows.values()].filter(({ data }) => data.sessionId === "s-mail" && data.role === "user").length,
    2,
  );
});

test("disconnecting Google deletes the follow-up replies too", async (t) => {
  const { documents, store } = withMemoryStore(t);
  await turn(async () => {
    markGmailDataRead();
    await saveConversationTurn("s-mail", "покажи пощата ми", "Писмо от Иван", "owner-1");
  });
  await turn(async () => {
    await listConversationMessages("s-mail", undefined, "owner-1");
    await saveConversationTurn("s-mail", "а от Мария?", "От Мария няма ново писмо.", "owner-1");
  });
  assert.equal(replies(documents, "s-mail").length, 2);
  const result = await store.deleteGmailConversationDocuments("owner-1");
  assert.equal(result.deleted, 2);
  assert.deepEqual(replies(documents, "s-mail"), []);
});

test("a reader that leaves Gmail replies out carries nothing", async (t) => {
  const { documents } = withMemoryStore(t);
  await turn(async () => {
    markGmailDataRead();
    await saveConversationTurn("s-mail", "покажи пощата ми", "Писмо от Иван", "owner-1");
  });
  await turn(async () => {
    const history = await listConversationMessages("s-mail", undefined, "owner-1", { carryGmail: false });
    assert.equal(history.length, 2);
    assert.equal(gmailDataInThisTurn(), false);
    await saveConversationTurn("s-other", "въпрос", "Отговор", "owner-1");
  });
  assert.equal(replies(documents, "s-other")[0].gmailDerived, undefined);
});

test("the project context of other chats leaves Gmail replies out and carries nothing", async (t) => {
  withMemoryStore(t);
  await turn(async () => {
    markGmailDataRead();
    await saveConversationTurn("s-mail", "покажи пощата ми", "Писмо от Иван: среща утре", "owner-1");
  });
  await turn(async () => {
    await saveConversationTurn("s-plan", "план за седмицата", "Понеделник: оферта.", "owner-1");
  });
  await turn(async () => {
    const context = await loadProjectConversationContext({
      ownerId: "owner-1",
      projectId: "p1",
      sessionId: "s-now",
      loadWorkspace: async () => ({
        persisted: true,
        state: {
          projects: [
            {
              id: "p1",
              name: "Оферта",
              objective: "Да пратим офертата",
              decisions: [],
              conversationIds: ["s-mail", "s-plan", "s-now"],
            },
          ],
        },
      }),
    });
    assert.deepEqual(context.conversations, [
      [{ role: "user", content: "покажи пощата ми" }],
      [
        { role: "user", content: "план за седмицата" },
        { role: "assistant", content: "Понеделник: оферта." },
      ],
    ]);
    assert.equal(JSON.stringify(context).includes("Иван"), false);
    assert.equal(gmailDataInThisTurn(), false, "this chat's reply is not made from the mail");
  });
});

test("a connector follow-up after a Gmail reply carries its end too", async (t) => {
  const { documents } = withMemoryStore(t);
  await turn(async () => {
    markGmailDataRead();
    await saveConversationTurn("mcp-mail", "каво имам в пошата", "Писмо от Иван", "primary-user");
  });
  const [mailReply] = replies(documents, "mcp-mail");
  const saved = [];
  const message = "кое е най-важно?";
  await sendMcpAgentMessage(
    { ownerId: "primary-user", message, sessionId: "mcp-mail", identity: { role: "owner", displayName: "Радко" } },
    {
      loadWorkspace: async () => ({
        state: {
          activeProjectId: "project-1",
          activeAgentId: "agent-1",
          projects: [{ id: "project-1", name: "Проба", objective: "", run: null }],
          agents: [{ id: "agent-1", name: "NovariumAI", role: "builder", model: "auto", purpose: "", engine: "novarium" }],
        },
      }),
      listMemories: async () => [],
      listMessages: listConversationMessages,
      askAi: async () => "Писмото от Иван.",
      saveTurn: async (sessionId) => {
        saved.push({ sessionId, fields: gmailFieldsForThisTurn() });
      },
      runTask: async () => ({ requests: [], results: [], task: null, plannerUsed: false }),
      getGoogleSession: async () => "google-session",
      getGitHubSession: async () => null,
      auditTask: async () => {},
      readWords: async () => ({ type: "none" }),
    },
  );
  assert.equal(saved.length, 1);
  assert.equal(saved[0].sessionId, "mcp-mail");
  assert.equal(saved[0].fields?.gmailDerived, true);
  assert.equal(saved[0].fields.gmailExpiresAt.getTime(), mailReply.gmailExpiresAt.getTime());
  assert.equal(gmailDataInThisTurn(), false, "nothing leaks out of the turn");
});
