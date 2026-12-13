import assert from "node:assert/strict";
import test from "node:test";

import {
  assignCopilotIssue,
  formatCopilotIssueResult,
} from "../src/services/copilotIssueService.js";

const ownerId = "owner-1";
const sessionId = "session-1";
const githubSession = {
  login: "radostinvgeorgiev-commits",
  accessToken: "github-user-token",
};
const env = {
  GITHUB_REPOSITORY: "radostinvgeorgiev-commits/sunchron-backend",
  SYNCHRON_OWNER_GITHUB_LOGIN: "radostinvgeorgiev-commits",
};

function githubResponse(data) {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("dispatches an explicitly requested task without a per-task confirmation", async () => {
  const requests = [];
  let auditInput;
  const issue = await assignCopilotIssue({
    ownerId,
    sessionId,
    githubSession,
    message: "Добави тестове за статуса на задачите.",
    workContext: {
      project: { name: "NovariumAI", objective: "Проверими GitHub задачи" },
    },
    env,
    executeWrite: async (input) => {
      auditInput = input;
      return input.execute();
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      assert.equal(options.headers.Authorization, "Bearer github-user-token");
      assert.equal(
        options.headers["GraphQL-Features"],
        "coding_agent_model_selection",
      );
      if (requests.length === 1) {
        return githubResponse({
          repository: {
            id: "repo-node-id",
            suggestedActors: {
              nodes: [{ login: "copilot-swe-agent", id: "copilot-bot-node-id" }],
            },
          },
        });
      }
      return githubResponse({
        createIssue: {
          issue: {
            number: 123,
            title: "Добави тестове за статуса на задачите.",
            url: "https://github.com/radostinvgeorgiev-commits/sunchron-backend/issues/123",
            assignees: {
              nodes: [{ id: "copilot-bot-node-id", login: "copilot-swe-agent" }],
            },
          },
        },
      });
    },
  });

  assert.equal(auditInput.action, "github.copilot.assignment");
  assert.equal(auditInput.capability, "code.copilot-task");
  assert.equal(auditInput.auditDecision, "allowed");
  assert.equal(auditInput.resource, env.GITHUB_REPOSITORY);
  assert.equal(auditInput.confirmationId, undefined);
  assert.equal(issue.number, 123);
  assert.equal(issue.assigned, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.variables.input.agentAssignment.baseRef, "main");
  assert.deepEqual(requests[1].body.variables.input.assigneeIds, [
    "copilot-bot-node-id",
  ]);
  assert.match(
    requests[1].body.variables.input.body,
    /Проект: NovariumAI/u,
  );
  assert.match(
    requests[1].body.variables.input.agentAssignment.customInstructions,
    /Do not merge or deploy/u,
  );
  assert.match(formatCopilotIssueResult(issue), /Issue #123/u);
});

test("blocks secret-like prompts before audit or GitHub calls", async () => {
  let auditCalls = 0;
  let githubCalls = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Публикувай API_KEY=sk-proj-123456789012345678901234.",
        env,
        executeWrite: async () => {
          auditCalls += 1;
        },
        fetchImpl: async () => {
          githubCalls += 1;
        },
      }),
    (error) => error.code === "COPILOT_TASK_SECRET_BLOCKED",
  );
  assert.equal(auditCalls, 0);
  assert.equal(githubCalls, 0);
});

test("requires an authorized connected GitHub session", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession: { ...githubSession, accessToken: "" },
        message: "Добави тест.",
        env,
        executeWrite: async () => {
          calls += 1;
        },
      }),
    (error) => error.code === "COPILOT_GITHUB_SESSION_INVALID",
  );
  assert.equal(calls, 0);

  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession: { ...githubSession, login: "another-user" },
        message: "Добави тест.",
        env,
        executeWrite: async () => {
          calls += 1;
        },
      }),
    (error) => error.code === "COPILOT_OWNER_GITHUB_REQUIRED",
  );
  assert.equal(calls, 0);
});

test("does not retry a task when GitHub's mutation result is uncertain", async () => {
  let requests = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Добави тест.",
        env,
        executeWrite: async ({ execute }) => execute(),
        fetchImpl: async () => {
          requests += 1;
          if (requests === 1) {
            return githubResponse({
              repository: {
                id: "repo-node-id",
                suggestedActors: {
                  nodes: [{ id: "agent", login: "copilot-swe-agent" }],
                },
              },
            });
          }
          throw new Error("connection lost");
        },
      }),
    (error) => error.code === "COPILOT_GITHUB_RESULT_UNCERTAIN",
  );
  assert.equal(requests, 2);
});

test("does not create an issue if Copilot is unavailable for the repository", async () => {
  let requests = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Добави тест.",
        env,
        executeWrite: async ({ execute }) => execute(),
        fetchImpl: async () => {
          requests += 1;
          return githubResponse({
            repository: { id: "repo-node-id", suggestedActors: { nodes: [] } },
          });
        },
      }),
    (error) => error.code === "COPILOT_AGENT_NOT_AVAILABLE",
  );
  assert.equal(requests, 1);
});
