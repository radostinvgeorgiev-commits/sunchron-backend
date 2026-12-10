import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";

import {
  confirmCopilotIssue,
  formatCopilotIssueResult,
  prepareCopilotIssue,
} from "../src/services/copilotIssueService.js";
import { buildCapabilityReplies } from "../src/routes/chat.js";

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
const fingerprint = (kind, value) =>
  createHash("sha256")
    .update(`novarium-copilot-${kind}-v1\0`)
    .update(value)
    .digest("hex");

test("prepares an exact Copilot issue assignment and blocks secret-like prompts", async () => {
  let saved;
  const prepared = await prepareCopilotIssue({
    ownerId,
    sessionId,
    githubSession,
    message: "Добави тестове за статуса на задачите.",
    workContext: {
      project: { name: "NovariumAI", objective: "Проверими GitHub задачи" },
    },
    env,
    createConfirmation: async (value) => {
      saved = value;
      return { id: "confirmation-1", expiresAt: 123 };
    },
  });

  assert.equal(saved.action, "github.write:copilot_assignment");
  assert.equal(saved.resource.repository, env.GITHUB_REPOSITORY);
  assert.equal(saved.resource.baseBranch, "main");
  assert.match(saved.params.body, /Проект: NovariumAI/u);
  assert.match(prepared.output, /Нищо не е изпратено още/u);
  const reply = buildCapabilityReplies([{
    status: "fulfilled",
    request: { capability: "code.copilot-task" },
    result: { requiresConfirmation: true, output: prepared.output, metadata: { summary: prepared.summary } },
  }], {
    taskConfirmation: {
      confirmationId: "12345678-1234-1234-1234-123456789012",
      expiresAt: "2026-12-10T10:00:00Z",
      items: [{}],
    },
  }).join("\n");
  assert.ok(reply.includes(saved.params.title));
  assert.ok(reply.includes(saved.params.body));
  assert.match(reply, /Do not merge or deploy/u);
  assert.match(reply, /Потвърждавам NovariumAI задача:/u);
  assert.doesNotMatch(reply, /Потвърждавам NovariumAI Copilot задача:/u);

  await assert.rejects(
    () =>
      prepareCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Публикувай API_KEY=sk-proj-123456789012345678901234.",
        env,
        createConfirmation: async () => {
          throw new Error("must not create confirmation");
        },
      }),
    (error) => error.code === "COPILOT_TASK_SECRET_BLOCKED",
  );
});

test("creates one confirmed issue with the Copilot agent assignment", async () => {
  const requests = [];
  let consumed = 0;
  const result = await confirmCopilotIssue({
    ownerId,
    sessionId,
    githubSessionId: "github-session-1",
    confirmationId: "confirmation-1",
    env,
    resolveGitHubSession: async () => githubSession,
    validateConfirmation: async () => ({
      action: "github.write:copilot_assignment",
      resource: {
        ownerFingerprint:
          fingerprint("owner", ownerId),
        githubLoginFingerprint:
          fingerprint("login", githubSession.login),
        repository: env.GITHUB_REPOSITORY,
        baseBranch: "main",
      },
      params: {
        title: "Добави тестове",
        body: "Добави тестове за статуса на задачите.",
      },
    }),
    consumeConfirmation: async () => {
      consumed += 1;
    },
    executeWrite: async ({ execute }) => execute(),
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      assert.equal(options.headers.Authorization, "Bearer github-user-token");
      assert.equal(
        options.headers["GraphQL-Features"],
        "coding_agent_model_selection",
      );
      if (requests.length === 1) {
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                id: "repo-node-id",
                suggestedActors: {
                  nodes: [
                    {
                      login: "copilot-swe-agent",
                      id: "copilot-bot-node-id",
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            createIssue: {
              issue: {
                number: 123,
                title: "Добави тестове",
                url: "https://github.com/radostinvgeorgiev-commits/sunchron-backend/issues/123",
                assignees: { nodes: [{ id: "copilot-bot-node-id", login: "Copilot" }] },
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.equal(consumed, 1);
  assert.equal(result.number, 123);
  assert.equal(result.assignees[0], "Copilot");
  assert.equal(result.assigned, true);
  assert.match(formatCopilotIssueResult(result), /потвърди възлагането/u);
  assert.match(formatCopilotIssueResult({ ...result, assigned: false }), /не потвърди възлагането/u);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://api.github.com/graphql");
  assert.deepEqual(requests[1].body.variables.input.assigneeIds, [
    "copilot-bot-node-id",
  ]);
  assert.deepEqual(
    Object.keys(requests[1].body.variables.input.agentAssignment).sort(),
    ["baseRef", "customAgent", "customInstructions", "targetRepositoryId"],
  );
  assert.equal(
    requests[1].body.variables.input.agentAssignment.baseRef,
    "main",
  );
  assert.match(
    requests[1].body.variables.input.agentAssignment.customInstructions,
    /Do not merge or deploy/u,
  );
});

test("a lost response after mutation is reported as uncertain without retrying", async () => {
  let requests = 0;
  await assert.rejects(
    () => confirmCopilotIssue({
      ownerId,
      sessionId,
      githubSessionId: "github-session-1",
      confirmationId: "confirmation-1",
      env,
      resolveGitHubSession: async () => githubSession,
      validateConfirmation: async () => ({
        action: "github.write:copilot_assignment",
        resource: {
          ownerFingerprint: fingerprint("owner", ownerId),
          githubLoginFingerprint: fingerprint("login", githubSession.login),
          repository: env.GITHUB_REPOSITORY,
          baseBranch: "main",
        },
        params: { title: "Test", body: "Test" },
      }),
      consumeConfirmation: async () => {},
      executeWrite: async ({ execute }) => execute(),
      fetchImpl: async () => {
        requests += 1;
        if (requests === 1) {
          return new Response(JSON.stringify({
            data: { repository: { id: "repo", suggestedActors: { nodes: [{ id: "agent", login: "copilot-swe-agent" }] } } },
          }));
        }
        throw new Error("connection lost");
      },
    }),
    (error) => error.code === "COPILOT_GITHUB_RESULT_UNCERTAIN",
  );
  assert.equal(requests, 2);
});

test("rejects a confirmation belonging to another owner before contacting GitHub", async () => {
  let requests = 0;
  await assert.rejects(
    () =>
      confirmCopilotIssue({
        ownerId,
        sessionId,
        githubSessionId: "github-session-1",
        confirmationId: "confirmation-1",
        env,
        resolveGitHubSession: async () => githubSession,
        validateConfirmation: async () => ({
          action: "github.write:copilot_assignment",
          resource: {
            ownerFingerprint: "another-owner",
            githubLoginFingerprint: "another-login",
            repository: env.GITHUB_REPOSITORY,
            baseBranch: "main",
          },
          params: { title: "Test", body: "Test" },
        }),
        fetchImpl: async () => {
          requests += 1;
          throw new Error("GitHub must not be called");
        },
      }),
    (error) => error.code === "COPILOT_CONFIRMATION_OWNER_MISMATCH",
  );
  assert.equal(requests, 0);
});
