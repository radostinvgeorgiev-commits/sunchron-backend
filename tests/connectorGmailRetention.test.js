import assert from "node:assert/strict";
import test from "node:test";

import {
  gmailDataReadThisTurn,
  markGmailDataRead,
  runInGmailTurnScope,
  withGmailTurnScope,
} from "../src/services/gmailRetentionService.js";
import { sendMcpAgentMessage } from "../src/services/mcpAgentConversationService.js";

const owner = { role: "owner", displayName: "Радко" };
const read = {
  capability: "mail.read",
  action: "mail.read",
  message: "каво имам в пошата",
  input: { query: "newer_than:1d" },
};

function dependencies({ readsGmail, saved }) {
  return {
    loadWorkspace: async () => ({
      state: {
        activeProjectId: "project-1",
        activeAgentId: "agent-1",
        projects: [{ id: "project-1", name: "Проба", objective: "", run: null }],
        agents: [{ id: "agent-1", name: "NovariumAI", role: "builder", model: "auto", purpose: "", engine: "novarium" }],
      },
    }),
    listMemories: async () => [],
    listMessages: async () => [],
    askAi: async () => "Отговор на модела.",
    // What the real saveConversationTurn checks when it saves the reply.
    saveTurn: async (sessionId) => {
      saved.push({ sessionId, gmail: gmailDataReadThisTurn() });
    },
    runTask: async () => {
      // The Gmail read in googleDriveService.js marks the request the same way.
      await Promise.resolve();
      if (readsGmail) markGmailDataRead();
      return {
        requests: [read],
        results: [
          {
            status: "fulfilled",
            request: read,
            result: { output: "Последни съобщения в Gmail:\n• Проба", requiresConfirmation: false },
          },
        ],
        task: { id: "task-1", status: "completed", verified: true },
        plannerUsed: false,
      };
    },
    getGoogleSession: async () => "google-session",
    getGitHubSession: async () => null,
    auditTask: async () => {},
    readWords: async () => ({ type: "requests", requests: [read] }),
  };
}

test("a connector turn that read Gmail is saved with the 30-day mark, one that did not is not", async () => {
  const saved = [];
  // Both at once, so each turn has to keep its own mark.
  await Promise.all([
    sendMcpAgentMessage(
      { ownerId: "primary-user", message: "каво имам в пошата", sessionId: "mcp-mail", identity: owner },
      dependencies({ readsGmail: true, saved }),
    ),
    sendMcpAgentMessage(
      { ownerId: "primary-user", message: "каво имам в пошата", sessionId: "mcp-other", identity: owner },
      dependencies({ readsGmail: false, saved }),
    ),
  ]);
  assert.deepEqual(
    saved.sort((left, right) => left.sessionId.localeCompare(right.sessionId)),
    [
      { sessionId: "mcp-mail", gmail: true },
      { sessionId: "mcp-other", gmail: false },
    ],
  );
  // Nothing leaks out of the turn.
  assert.equal(gmailDataReadThisTurn(), false);
});

test("a nested call marks the request around it; without one it gets its own scope", async () => {
  await runInGmailTurnScope(async () => {
    await withGmailTurnScope(async () => {
      markGmailDataRead();
    });
    assert.equal(gmailDataReadThisTurn(), true);
  });

  let inside;
  await withGmailTurnScope(async () => {
    markGmailDataRead();
    inside = gmailDataReadThisTurn();
  });
  assert.equal(inside, true);
  assert.equal(gmailDataReadThisTurn(), false);
});
