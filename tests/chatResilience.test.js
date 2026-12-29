import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.AI_CORE_PROVIDER = "openai";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";

const { default: app } = await import("../server.js");
const { setFirestoreMemoryStoreForTests } = await import(
  "../src/services/memoryService.js"
);

// A memory store whose every call fails, as when Firestore is unreachable.
function unavailableMemoryStore() {
  return new Proxy(
    {},
    {
      get: () => async () => {
        const error = new Error("Firestore unavailable");
        error.code = "FIRESTORE_UNAVAILABLE";
        error.status = 503;
        throw error;
      },
    },
  );
}
const { createGitHubSession } =
  await import("../src/services/githubOAuthService.js");
const ownerSession = await createGitHubSession(
  { access_token: "test-owner-token" },
  async () =>
    new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), {
      status: 200,
    }),
);
const OWNER_COOKIE = `synchron_github_session=${ownerSession.id}`;

test("Work Auto stops on uncertain Grok 503 instead of starting another potentially billable attempt", async (t) => {
  const previous = {
    AI_CORE_PROVIDER: process.env.AI_CORE_PROVIDER,
    GROK_API_KEY: process.env.GROK_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };
  Object.assign(process.env, {
    AI_CORE_PROVIDER: "grok",
    GROK_API_KEY: "test-grok-key",
    GEMINI_API_KEY: "test-gemini-key",
  });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const hosts = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = new URL(url).hostname;
    hosts.push(host);
    if (host === "api.x.ai") return new Response("", { status: 503 });
    assert.equal(host, "generativelanguage.googleapis.com");
    return Response.json({
      modelVersion: "gemini-test",
      candidates: [{ content: { parts: [{ text: "Добър ден!" }] } }],
    });
  });
  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", OWNER_COOKIE)
    .send({
      sessionId: "work-greeting-fallback",
      message: "Добър ден",
      mode: "work",
      workContext: { agent: { name: "Код", role: "coder", engine: "codex" } },
    })
    .expect(200);
  assert.deepEqual(hosts, ["api.x.ai"]);
  assert.match(response.text, /event: error/u);
  assert.match(response.text, /GROK_UPSTREAM_ERROR/u);
  assert.doesNotMatch(response.text, /event: done|code\.analyze/u);
});

test("Codex is no longer a Council choice", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no AI call expected");
  });
  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", OWNER_COOKIE)
    .send({
      sessionId: "work-council-codex",
      message: "Дай кратка оценка.",
      mode: "work",
      council: true,
      councilProviders: ["codex"],
    })
    .expect(200);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.match(response.text, /event: error/u);
  assert.match(response.text, /Невалиден избор на AI двигатели/u);
});

test("chat rejects oversized messages before calling paid AI", async () => {
  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", OWNER_COOKIE)
    .send({ sessionId: "bounded-chat", message: "x".repeat(6_001) })
    .expect(413);

  assert.equal(response.body.code, "CHAT_MESSAGE_TOO_LONG");
});

test("chat rejects unsafe session identifiers before logging or storage", async () => {
  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", OWNER_COOKIE)
    .send({ sessionId: "unsafe\nsession", message: "Здравей" })
    .expect(400);

  assert.equal(response.body.code, "CHAT_INVALID_SESSION_ID");
});

test("normal AI chat continues when persistent memory is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  setFirestoreMemoryStoreForTests(unavailableMemoryStore());
  let aiRequest;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === "https://api.openai.com/v1/responses") {
      aiRequest = JSON.parse(options.body);
    }
    return new Response(
      JSON.stringify({
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Работя нормално." }],
          },
        ],
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "resilience-test",
        message: "Да.",
        recentHistory: [
          { role: "user", content: "Предложи една проверка." },
          {
            role: "assistant",
            content: "Предлагам проверка на чата. Да я изпълня ли?",
          },
        ],
      })
      .expect(200);

    assert.match(response.text, /Работя нормално\./u);
    // The saved turns could not be read, so of the page's turns only the
    // person's own words go to the model: an answer the page sends could be
    // a Gmail reply that was deleted or has ended (gmailRetentionService.js).
    assert.deepEqual(
      aiRequest.input.slice(1).map(({ role, content }) => ({ role, content })),
      [
        { role: "user", content: "Предложи една проверка." },
        { role: "user", content: "Да." },
      ],
    );
    assert.match(response.text, /"memoryAvailable":false/u);
    assert.match(response.text, /"conversationPersisted":false/u);
    assert.match(response.text, /"warningCode":"CONVERSATION_NOT_SAVED"/u);
    assert.match(response.text, /event: done/u);
  } finally {
    globalThis.fetch = originalFetch;
    setFirestoreMemoryStoreForTests(null);
  }
});

test("normal chat emits a bounded memory candidate without writing it", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === "https://api.openai.com/v1/responses") {
      return new Response(
        JSON.stringify({
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "Разбрах те." }],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("", { status: 503 });
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "memory-candidate-route",
        message: "Казвам се Радко.",
      })
      .expect(200);

    assert.match(
      response.text,
      /"memoryCandidates":\[\{"fact":"Казвам се Радко","scope":"personal"/u,
    );
    assert.match(response.text, /"memoryCandidateCount":1/u);
    assert.doesNotMatch(response.text, /"memoryUpdated":true/u);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normal chat uses OpenAI Responses without the removed DigitalOcean agent", async () => {
  const originalFetch = globalThis.fetch;
  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-openai-key";

  globalThis.fetch = async (url, options = {}) => {
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    return new Response(
      JSON.stringify({
        model: "gpt-5.6-terra-verified",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Отговор от OpenAI." }],
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({ sessionId: "openai-primary-test", message: "Здравей" })
      .expect(200);

    assert.match(response.text, /Отговор от OpenAI\./u);
    assert.match(response.text, /"provider":"openai"/u);
    assert.match(response.text, /"model":"gpt-5.6-terra-verified"/u);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAiKey;
  }
});

test("runtime model question answers from verified OpenAI response metadata", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        model: "gpt-5.6-terra-verified",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "Не мога да проверя локалните файлове.",
              },
            ],
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "runtime-model-test",
        message: "Кой AI доставчик и кой модел използва този разговор?",
      })
      .expect(200);

    assert.match(
      response.text,
      /Този отговор реално е обработен от openai · gpt-5\.6-terra-verified\./u,
    );
    assert.doesNotMatch(response.text, /Не мога да проверя локалните файлове/u);
    assert.match(response.text, /"provider":"openai"/u);
    assert.match(response.text, /"model":"gpt-5.6-terra-verified"/u);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normal chat does not call the removed DigitalOcean agent when OpenAI is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-openai-key";
  const calledUrls = [];

  globalThis.fetch = async (url) => {
    calledUrls.push(String(url));
    return new Response("temporary failure", { status: 503 });
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({ sessionId: "digitalocean-fallback-test", message: "Здравей" })
      .expect(200);

    assert.equal(calledUrls.length, 1);
    assert.match(calledUrls[0], /api\.openai\.com\/v1\/responses/u);
    assert.match(response.text, /Връзката с AI ядрото/u);
    assert.doesNotMatch(response.text, /"provider":"digitalocean"/u);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAiKey;
  }
});

test("verified GitHub results bypass AI rewriting", async () => {
  const originalFetch = globalThis.fetch;
  const { DEFAULT_OPENAI_PLANNER_MODEL } = await import("../src/services/novariumService.js");
  const plannerModel = process.env.OPENAI_PLANNER_MODEL || DEFAULT_OPENAI_PLANNER_MODEL;
  let openAiCalls = 0;
  let validPlannerCalls = 0;
  let githubCalls = 0;
  let latestMainReads = 0;
  const fullMainSha = "abc1234567890123456789012345678901234567";

  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("api.openai.com/v1/responses")) {
      openAiCalls += 1;
      const body = JSON.parse(options.body);
      if (body.model === plannerModel) {
        validPlannerCalls += 1;
        return new Response(
          JSON.stringify({
            model: "gpt-fixture-reported",
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({calls:[{
                      capability:"code.read",
                      request: body.input[0].content.includes("Коя ревизия беше добавена най-скоро")
                        ? "Установи коя е най-скорошната ревизия на проекта."
                        : "Покажи последния commit в GitHub.",
                      scope:"project",
                    }]}),
                  },
                ],
              },
            ],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }

      throw new Error("Verified GitHub output must not be sent back to AI.");
    }

    if (String(url).includes("api.github.com/repos/")) {
      githubCalls += 1;
      const isMain = new URL(String(url)).searchParams.get("sha") === "main";
      if (isMain) {
        latestMainReads += 1;
        assert.equal(new URL(String(url)).searchParams.get("per_page"), "1");
      }
      assert.equal(options.headers.Authorization, "Bearer test-owner-token");
      return new Response(
        JSON.stringify([
          {
            sha: isMain ? fullMainSha : "abc123456789",
            html_url: "https://github.com/example/repo/commit/abc123456789",
            commit: {
              message: "Agentic result",
              author: { name: "Synchron", date: "2026-07-27T12:00:00Z" },
            },
          },
        ]),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }

    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "agentic-tool-test",
        message: "Покажи последния commit в GitHub.",
      })
      .expect(200);

    assert.equal(openAiCalls, 0, "an explicit current-turn read bypasses the planner");
    assert.equal(githubCalls, 1);
    assert.match(response.text, /Последната реална промяна в GitHub е/u);
    assert.match(response.text, /abc1234 — Agentic result/u);
    assert.match(response.text, /"mode":"verified-tool-output"/u);
    const directDone = JSON.parse(response.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
    assert.equal(directDone.executionReceipt.origin, "direct");
    assert.equal(directDone.executionReceipt.planner.status, "not_used");
    assert.equal(directDone.executionReceipt.taskId, directDone.task.id);

    // Non-direct wording takes the existing planner path. Verified tool
    // output must still bypass any second model call.
    const planned = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "agentic-tool-planned-test",
        message: "Моля те, покажи последния commit в GitHub.",
      })
      .expect(200);
    assert.equal(openAiCalls, 1, "planner called once, no model rewrite");
    assert.equal(validPlannerCalls, 1, "successful configured planner fixture");
    assert.equal(githubCalls, 2);
    assert.match(planned.text, /Последната реална промяна в GitHub е/u);
    assert.match(planned.text, /abc1234 — Agentic result/u);
    assert.match(planned.text, /"mode":"verified-tool-output"/u);
    const overlapDone = JSON.parse(planned.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
    assert.equal(overlapDone.executionReceipt.origin, "preplanner_fallback");
    assert.equal(overlapDone.executionReceipt.planner.reportedModel, "gpt-fixture-reported");
    const prompt = "Коя ревизия беше добавена най-скоро в нашия проект?";
    const { detectCapabilityRequests } = await import("../src/routes/chat.js");
    assert.deepEqual(detectCapabilityRequests(prompt, { toolInventory: true }), []);
    const mediated = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({ sessionId: "agentic-tool-mediated-test", message: prompt })
      .expect(200);
    assert.equal(openAiCalls, 2);
    assert.match(mediated.text, new RegExp(`main SHA: ${fullMainSha}`, "u"));
    assert.match(mediated.text, /Agentic result/u);
    assert.equal(githubCalls, 3);
    assert.equal(latestMainReads, 1);
    const done = JSON.parse(mediated.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
    assert.equal(done.executionReceipt.origin, "capability_planner");
    assert.equal(done.executionReceipt.planner.provider, "openai");
    assert.equal(done.executionReceipt.planner.reportedModel, "gpt-fixture-reported");
    assert.equal(done.executionReceipt.planner.modelReported, true);
    assert.equal(done.executionReceipt.taskId, done.task.id);
    assert.equal(done.executionReceipt.tool, "github-read");
    assert.equal(done.executionReceipt.outcome, "completed");
    assert.doesNotMatch(JSON.stringify(done.executionReceipt), /abc1234|Agentic result|test-owner-token|Коя ревизия/u);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("explicit GitHub request still runs when the AI planner returns no tools", async () => {
  const originalFetch = globalThis.fetch;
  let plannerCalls = 0;
  let githubCalls = 0;

  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("api.openai.com/v1/responses")) {
      const body = JSON.parse(options.body);
      if (body.model === "gpt-5.6-luna") {
        plannerCalls += 1;
        return new Response(
          JSON.stringify({
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: '{"calls":[]}' }],
              },
            ],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }

      throw new Error("Verified GitHub output must not be sent back to AI.");
    }

    if (String(url).includes("api.github.com/repos/")) {
      githubCalls += 1;
      return new Response(
        JSON.stringify([
          {
            sha: "planner-safe123456",
            html_url:
              "https://github.com/example/repo/commit/planner-safe123456",
            commit: {
              message: "Planner cannot suppress tools",
              author: { name: "Synchron", date: "2026-07-27T12:00:00Z" },
            },
          },
        ]),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }

    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "planner-empty-github-test",
        message: "Провери хъба.",
      })
      .expect(200);

    assert.equal(plannerCalls, 0);
    assert.equal(githubCalls, 1);
    assert.match(response.text, /Последната реална промяна в GitHub е/u);
    assert.match(response.text, /Planner cannot suppress tools/u);
    assert.match(response.text, /"mode":"verified-tool-output"/u);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("explicit memory writes fail safely when memory is unavailable", async () => {
  setFirestoreMemoryStoreForTests(unavailableMemoryStore());
  // The words are read once more by a small model before a write at once;
  // no real model is reached from a test.
  const originalFetch = globalThis.fetch;
  const outside = [];
  globalThis.fetch = async (url) => {
    outside.push(new URL(String(url)).host);
    throw new Error("No network in this test.");
  };
  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "resilience-memory-test",
        message: "Запомни, че любимият ми цвят е син.",
      })
      .expect(503);

    assert.match(response.body.error, /Нищо не беше записано или изтрито/u);
    for (const host of outside) {
      assert.match(host, /^(?:api\.openai\.com|generativelanguage\.googleapis\.com)$/u);
    }
  } finally {
    globalThis.fetch = originalFetch;
    setFirestoreMemoryStoreForTests(null);
  }
});

test("independent tools still run when the OpenAI key is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /api\.github\.com\/repos\//u);
    return new Response(
      JSON.stringify([
        {
          sha: "abc123456789",
          html_url: "https://github.com/example/repo/commit/abc123456789",
          commit: {
            message: "Working tool without agent",
            author: { name: "Synchron", date: "2026-07-27T12:00:00Z" },
          },
        },
      ]),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({
        sessionId: "tool-without-agent-test",
        message:
          "Покажи последния commit в GitHub хранилището radostinvgeorgiev-commits/sunchron-backend.",
      })
      .expect(200);

    assert.match(response.text, /Working tool without agent/u);
    assert.match(response.text, /event: done/u);
    assert.doesNotMatch(response.text, /AI разговорът временно/u);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAiKey;
  }
});

test("normal chat reports only the missing AI connection", async () => {
  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  try {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({ sessionId: "missing-agent-test", message: "Здравей" })
      .expect(200);

    assert.match(response.text, /event: error/u);
    assert.match(response.text, /AI разговорът временно не е конфигуриран/u);
    assert.match(response.text, /Независимите инструменти остават достъпни/u);
  } finally {
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAiKey;
  }
});

test("Work uses stored project conversations and ignores client-provided links", async (t) => {
  const { setFirestoreWorkspaceStoreForTests } =
    await import("../src/services/workspaceStateService.js");
  const { setFirestoreMemoryStoreForTests } =
    await import("../src/services/memoryService.js");
  const { resolveMemoryOwnerId } =
    await import("../src/middleware/ownerAuth.js");
  const ownerId = resolveMemoryOwnerId("radostinvgeorgiev-commits");
  const keys = ["MEMORY_BACKEND", "PERSISTENCE_BACKEND"];
  const previous = keys.map((key) => process.env[key]);
  for (const key of keys) process.env[key] = "firestore";
  t.after(() => {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
    setFirestoreWorkspaceStoreForTests(null);
    setFirestoreMemoryStoreForTests(null);
  });
  setFirestoreWorkspaceStoreForTests({
    get: async () => ({
      data: {
        state: {
          projects: [
            {
              id: "project-launch",
              name: "Launch",
              decisions: ["Срокът е петък."],
              conversationIds: ["linked-chat", "current-chat"],
            },
          ],
        },
      },
    }),
  });
  const reads = [];
  setFirestoreMemoryStoreForTests({
    listProfileDocuments: async () => [],
    listConversationSessionDocuments: async (owner, id) => {
      assert.equal(owner, ownerId);
      reads.push(id);
      const messages =
        id === "current-chat"
          ? ["По-стара заявка от текущия чат.", "Последен запазен отговор."]
          : ["Синият файл е одобрен.", "Възстановявам бележката."];
      return messages.map((content, index) => ({
        id: `${id}-${index}`,
        data: {
          role: index ? "assistant" : "user",
          content,
          createdAt: `2026-11-21T00:00:0${index}Z`,
        },
      }));
    },
    commitConversationDocuments: async () => {},
  });
  let input;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    input = JSON.parse(options.body).input;
    return Response.json({ output_text: "Проектът е в срок." });
  });
  const result = await request(app)
    .post("/chat/chat")
    .set("Cookie", OWNER_COOKIE)
    .send({
      mode: "work",
      sessionId: "current-chat",
      message: "Обобщи контекста.",
      workContext: {
        project: {
          id: "project-launch",
          name: "Launch",
          conversationIds: ["unlinked-chat"],
        },
      },
      recentHistory: [
        { role: "assistant", content: "Последен запазен отговор." },
        { role: "user", content: "По-нова незаписана бележка." },
      ],
    })
    .expect(200);
  assert.match(result.text, /event: done/u);
  assert.deepEqual(reads, ["current-chat", "linked-chat"]);
  assert.match(result.text, /"linkedProjectContext":true/u);
  // The linked-chats reference comes before the conversation, so the
  // person's message directly follows the conversation (27.11.2026).
  assert.match(input[1].content, /^\[СПРАВКА ОТ СВЪРЗАНИ РАЗГОВОРИ/u);
  assert.match(input[1].content, /Синият файл е одобрен\./u);
  assert.match(input[1].content, /Срокът е петък\./u);
  assert.equal(input[2].content, "По-стара заявка от текущия чат.");
  assert.equal(
    input.filter(({ content }) => content === "Последен запазен отговор.")
      .length,
    1,
  );
  assert.equal(input.at(-2).content, "По-нова незаписана бележка.");
  assert.equal(input.at(-1).content, "Обобщи контекста.");
});

test("Work retries only Google providers when a selected model is unavailable", async (t) => {
  const config = {
    AI_CORE_PROVIDER: "grok",
    GEMINI_API_KEY: "test-gemini",
    GROK_API_KEY: "test-grok",
  };
  const previous = Object.fromEntries(
    Object.keys(config).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const host = new URL(url).hostname;
    calls.push(host);
    assert.equal(host, "generativelanguage.googleapis.com");
    return Response.json({
      candidates: [
        {
          content: {
            parts: [{ text: "Работният чат отговаря." }],
          },
        },
      ],
    });
  });

  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", OWNER_COOKIE)
    .send({
      sessionId: "work-provider-recovery",
      message: "Добър ден",
      mode: "work",
      workContext: {
        project: { name: "Тест" },
        agent: { name: "Личен помощник", model: "gpt-5.6-sol" },
      },
    })
    .expect(200);

  assert.deepEqual(calls, ["generativelanguage.googleapis.com"]);
  assert.match(response.text, /Работният чат отговаря\./u);
  assert.match(response.text, /"provider":"gemini"/u);
  assert.doesNotMatch(response.text, /event: error/u);
});

test("a long answer cut by the history limit never replays its own Next line", async (t) => {
  const { stripReplayedNextSteps } = await import(
    "../src/services/projectConversationContextService.js"
  );
  const answer =
    "Ето файла:\n```js\n" + "x();\n".repeat(1500) + "```\nСледва: отвори ЛИПА-742.";
  const turns = [
    { role: "user", content: "Дай ми файла." },
    { role: "assistant", content: answer },
  ];
  setFirestoreMemoryStoreForTests({
    listProfileDocuments: async () => [],
    listConversationSessionDocuments: async () =>
      turns.map((data, index) => ({
        id: `cut-history-${index}`,
        data: { ...data, createdAt: `2026-11-27T00:00:0${index}Z` },
      })),
    commitConversationDocuments: async () => {},
  });
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const inputs = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    inputs.push(JSON.parse(options.body).input);
    return Response.json({ output_text: "Разбирам." });
  });
  // From the saved turns alone, and with the page sending the same turns back.
  for (const recentHistory of [[], turns]) {
    await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({ sessionId: "cut-history", message: "Какво мислиш?", recentHistory })
      .expect(200);
  }
  assert.equal(inputs.length, 2);
  for (const input of inputs) {
    assert.deepEqual(
      input.slice(1).map(({ role, content }) => ({ role, content })),
      [
        { role: "user", content: "Дай ми файла." },
        {
          role: "assistant",
          content: stripReplayedNextSteps(answer).slice(-6000),
        },
        { role: "user", content: "Какво мислиш?" },
      ],
    );
    assert.doesNotMatch(JSON.stringify(input), /ЛИПА-742/u);
  }
});

test("Google fence read failure with a valid cookie does not break unrelated chat", async(t)=>{
  const {encryptGoogleSession,googleAccountKey,setFirestoreGoogleSessionStoreForTests,resetGoogleSessionsForTests}=await import("../src/services/googleDriveService.js");
  const {resolveMemoryOwnerId}=await import("../src/middleware/ownerAuth.js");
  const env={PERSISTENCE_BACKEND:"firestore",GOOGLE_CLIENT_ID:"test-google-client",GOOGLE_SESSION_ENCRYPTION_KEY:"test-google-encryption"};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  t.after(()=>{
    resetGoogleSessionsForTests();
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  });
  const ownerId=resolveMemoryOwnerId("radostinvgeorgiev-commits");
  const payload=encryptGoogleSession({
    accountKey:googleAccountKey(ownerId),primaryOwner:true,access_token:"test-only",expiresAt:Date.now()+3600000,
    scope:"https://www.googleapis.com/auth/calendar.events",
    id_token:"h."+Buffer.from(JSON.stringify({iss:"accounts.google.com",aud:env.GOOGLE_CLIENT_ID,sub:"synthetic"})).toString("base64url")+".s",
  });
  let fenceReads=0;
  setFirestoreGoogleSessionStoreForTests({
    getVersion:async()=>({payload,updateTime:"2026-12-27T18:00:00Z"}),
    getConsentState:async()=>{fenceReads++;throw Object.assign(new Error("synthetic"),{code:"FIRESTORE_UNAVAILABLE"});},
  });
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url)=>{
    calls.push(String(url));
    assert.equal(String(url),"https://api.openai.com/v1/responses");
    return Response.json({output_text:"Добър ден!"});
  });
  const cookie=OWNER_COOKIE+"; synchron_google_session=synthetic-google";
  const ordinary=await request(app).post("/chat/chat").set("Cookie",cookie)
    .send({sessionId:"google-fence-chat",message:"Добър ден",mode:"work"}).expect(200);
  assert.match(ordinary.text,/Добър ден!/u);
  assert.equal(ordinary.headers["x-novarium-google-connection"],"unknown");
  const count=calls.length;
  const calendar=await request(app).post("/chat/chat").set("Cookie",cookie)
    .send({sessionId:"google-fence-calendar",message:"Покажи ми календара",mode:"work"}).expect(503);
  assert.equal(calendar.body.code,"GOOGLE_RESTORE_INCOMPLETE");
  assert.equal(calls.length,count);
  assert.ok(fenceReads>=2);
});

test("owner chat assigns an existing Copilot issue once then reads the same issue without paid model or duplicate", async (t) => {
  const prior = {
    GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
    SYNCHRON_OWNER_GITHUB_LOGIN: process.env.SYNCHRON_OWNER_GITHUB_LOGIN,
  };
  Object.assign(process.env, {
    GITHUB_CLIENT_ID: "fixture-github-id",
    GITHUB_CLIENT_SECRET: "fixture-github-secret",
    SYNCHRON_OWNER_GITHUB_LOGIN: "radostinvgeorgiev-commits",
  });
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const repo = { id: "repo-node-id", nameWithOwner: "radostinvgeorgiev-commits/sunchron-backend" };
  const bot = { id: "bot-id", login: "copilot-swe-agent", __typename: "Bot" };
  const maintainer = { id: "maintainer-id", login: "maintainer" };
  let assigned = false;
  const calls = [];
  const issue = () => ({
    id: "issue-id",
    number: 968,
    state: "OPEN",
    title: "Existing task",
    body: "Existing task description",
    url: `https://github.com/${repo.nameWithOwner}/issues/968`,
    repository: repo,
    assignees: { nodes: assigned ? [maintainer, bot] : [maintainer], pageInfo: { hasNextPage: false } },
  });
  t.mock.method(globalThis, "fetch", async (url, opts = {}) => {
    assert.equal(String(url), "https://api.github.com/graphql", "no external model or other provider call");
    assert.equal(opts.headers.Authorization, "Bearer test-owner-token");
    const { query, variables } = JSON.parse(opts.body);
    assert.doesNotMatch(query, /createIssue|updateIssue|replaceActorsForAssignable/u);
    if (query.includes("query ExistingCopilotIssue")) {
      assert.equal(variables.number, 968);
      calls.push("read");
      return Response.json({ data: { repository: { ...repo, issue: issue(), suggestedActors: { nodes: [bot] } } } });
    }
    assert.match(query, /addAssigneesToAssignable/u);
    assert.equal(assigned, false);
    assert.equal(variables.input.assignableId, "issue-id");
    assert.deepEqual(variables.input.assigneeIds, ["bot-id"]);
    assert.equal(variables.input.agentAssignment.targetRepositoryId, "repo-node-id");
    calls.push("assign-existing");
    assigned = true;
    return Response.json({ data: { addAssigneesToAssignable: { assignable: issue() } } });
  });

  for (const [sessionId, expected] of [
    ["copilot-existing-first", /Възложих съществуващия GitHub Issue #968/u],
    ["copilot-existing-repeat", /вече е възложен на Copilot cloud agent/u],
  ]) {
    const response = await request(app)
      .post("/chat/chat")
      .set("Cookie", OWNER_COOKIE)
      .send({ sessionId, message: "Дай на пилота задача #968" })
      .expect(200);
    assert.match(response.text, expected);
    assert.match(response.text, /https:\/\/github\.com\/radostinvgeorgiev-commits\/sunchron-backend\/issues\/968/u);
    const done = JSON.parse(response.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
    assert.deepEqual(done.capabilities, ["code.copilot-task"]);
    assert.equal(done.mode, "verified-tool-output");
    assert.equal(done.task.verified, true);
  }
  assert.deepEqual(calls, ["read", "assign-existing", "read"]);
});
