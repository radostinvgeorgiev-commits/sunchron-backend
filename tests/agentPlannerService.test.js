import assert from "node:assert/strict";
import test from "node:test";

import {
  asksForLatestProjectRevision,
  hasExplicitReadOnlyBoundary,
  isReadOnlyIntegrationStatusRequest,
  planCapabilities,
  sanitizeCapabilityPlan,
  shouldUseAgentPlanner,
} from "../src/services/agentPlannerService.js";

test("latest project revision read intent excludes discussion, quotes, and extra instructions", () => {
  for (const message of [
    "Коя ревизия беше добавена най-скоро в нашия проект?",
    "Коя е най-новата ревизия на проекта.",
    "What is the latest revision of our project?",
  ]) assert.equal(asksForLatestProjectRevision(message), true, message);

  for (const message of [
    "Обсъди дали „Коя ревизия беше добавена най-скоро в нашия проект?“ е добър въпрос.",
    "Не изпълнявай: Коя ревизия беше добавена най-скоро в нашия проект?",
    "Коя ревизия беше добавена най-скоро в нашия проект? Идея за обсъждане.",
    "Напиши пример: Коя ревизия беше добавена най-скоро в нашия проект?",
  ]) assert.equal(asksForLatestProjectRevision(message), false, message);
});

test("planner keeps temporary calendar text inside a memory request out of tools", async () => {
  const requests = await planCapabilities({
    openAiApiKey: "openai-key",
    message: [
      "Запомни като постоянна памет следните факти.",
      "Временна информация: утре трябва да проверя календара — не записвай това като постоянен факт.",
      "Преди запис изчакай моето потвърждение.",
    ].join(" "),
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      assert.equal(request.store, false);
      assert.match(request.input[0].content, /Само споменаване/u);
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
    },
  });

  assert.deepEqual(requests, []);
});

test("planner creates a single GitHub read and write plan for one implementation task", async () => {
  const message =
    "Провери main и промени цвета на бутона Памет в GitHub хранилището.";
  const requests = await planCapabilities({
    openAiApiKey: "openai-key",
    message,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: [
                    "```json",
                    '{"calls":[',
                    '{"capability":"code.read","request":"Провери актуалния main и бутона Памет."},',
                    '{"capability":"code.write","request":"Промени цвета на бутона Памет."},',
                    '{"capability":"code.write","request":"Промени цвета на бутона Памет."}',
                    "]}",
                    "```",
                  ].join("\n"),
                },
              ],
            },
          ],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
  });

  test("planner routes GitHub code writes through Copilot and removes them at a read-only boundary", () => {
    const task =
      "Възложи на Copilot cloud agent задача: Добави тест за status endpoint.";
    assert.deepEqual(
      sanitizeCapabilityPlan(
        {
          calls: [
            {
              capability: "code.copilot-task",
              request: "Възложи тази задача на Copilot.",
            },
          ],
        },
        task,
      ),
      [
        {
          capability: "code.copilot-task",
          action: "github.copilot.assignment",
          message: task,
        },
      ],
    );
    assert.deepEqual(
      sanitizeCapabilityPlan(
        {
          calls: [{ capability: "code.copilot-task", request: task }],
        },
        "Само за четене: провери дали Copilot cloud agent е активен.",
      ),
      [],
    );
  });

  assert.deepEqual(
    requests.map(({ capability, message: requestMessage }) => ({
      capability,
      message: requestMessage,
    })),
    [
      {
        capability: "code.read",
        message: "Провери актуалния main и бутона Памет.",
      },
      { capability: "code.copilot-task", message },
    ],
  );
});

test("planner uses Gemini as the primary provider when it is configured", async () => {
  const requests = await planCapabilities({
    geminiApiKey: "gemini-key",
    openAiApiKey: "openai-key",
    message: "Провери Google Cloud runtime.",
    fetchImpl: async (url, options) => {
      assert.match(String(url), /generativelanguage\.googleapis\.com/u);
      assert.equal(options.headers["x-goog-api-key"], "gemini-key");
      const body = JSON.parse(options.body);
      assert.equal(body.generationConfig.responseMimeType, "application/json");
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '{"calls":[{"capability":"infrastructure.googlecloud.read","request":"Провери Google Cloud runtime."}]}',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.equal(requests[0].capability, "infrastructure.googlecloud.read");
});

test("planner falls back to OpenAI Responses when Gemini is unavailable", async () => {
  const calledUrls = [];
  const requests = await planCapabilities({
    geminiApiKey: "gemini-key",
    openAiApiKey: "openai-key",
    message: "Провери Google Cloud runtime.",
    fetchImpl: async (url, options) => {
      calledUrls.push(String(url));
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return new Response("temporary failure", { status: 503 });
      }
      assert.equal(url, "https://api.openai.com/v1/responses");
      const body = JSON.parse(options.body);
      assert.equal(body.model, "gpt-5.3-codex");
      return new Response(
        JSON.stringify({
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: '{"calls":[{"capability":"infrastructure.googlecloud.read","request":"Провери Google Cloud runtime."}]}',
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.equal(requests[0].capability, "infrastructure.googlecloud.read");
  assert.equal(calledUrls.length, 2);
});

test("planner does not call the removed DigitalOcean agent when OpenAI is unavailable", async () => {
  const calledUrls = [];
  await assert.rejects(
    planCapabilities({
      openAiApiKey: "openai-key",
      message: "Провери Supabase.",
      fetchImpl: async (url) => {
        calledUrls.push(String(url));
        return new Response("temporary failure", { status: 503 });
      },
    }),
    (error) => error?.code === "AGENT_PLANNER_UNAVAILABLE",
  );

  assert.equal(calledUrls.length, 1);
  assert.match(calledUrls[0], /api\.openai\.com\/v1\/responses/u);
});

test("sanitizer rejects unknown capabilities and keeps valid scopes", () => {
  const requests = sanitizeCapabilityPlan(
    {
      calls: [
        {
          capability: "memory.read",
          request: "Провери проектната памет.",
          scope: "project",
        },
        { capability: "payment.execute", request: "Плати." },
      ],
    },
    "Заявка",
  );

  assert.deepEqual(requests, [
    {
      capability: "memory.read",
      action: "memory.read",
      message: "Провери проектната памет.",
      scope: "project",
    },
  ]);
});

test("planner drops the retired Supabase status capability", () => {
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          {
            capability: "database.status",
            request: "Провери статуса на Supabase.",
          },
        ],
      },
      "Провери Supabase.",
    ),
    [],
  );
});

test("planner accepts the read-only Copilot task status capability", () => {
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          {
            capability: "code.task-status",
            request: "Провери GitHub задача #83.",
          },
        ],
      },
      "Провери GitHub задача #83.",
    ),
    [
      {
        capability: "code.task-status",
        action: "github.read",
        message: "Провери GitHub задача #83.",
      },
    ],
  );
});

test("planner carries an exact commit SHA into the confirmed Cloud Build trigger action", () => {
  const message =
    "Стартирай Cloud Build deploy за main commit 6dbfb750813c47cca439db5bc3e9a3debbbb5a3a.";
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          {
            capability: "infrastructure.googlecloud.write",
            operation: "run_cloud_build_trigger",
            input: {
              commitSha: "6DBFB750813C47CCA439DB5BC3E9A3DEBBBB5A3A",
            },
            request: message,
          },
        ],
      },
      message,
    ),
    [
      {
        capability: "infrastructure.googlecloud.write",
        action: "infrastructure.write",
        message,
        operation: "run_cloud_build_trigger",
        input: {
          commitSha: "6dbfb750813c47cca439db5bc3e9a3debbbb5a3a",
          branch: "main",
        },
      },
    ],
  );
});

test("planner drops Cloud Build trigger runs without an exact commit SHA", () => {
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          {
            capability: "infrastructure.googlecloud.write",
            operation: "run_cloud_build_trigger",
            request: "Стартирай deploy на main.",
          },
        ],
      },
      "Стартирай deploy на main.",
    ),
    [],
  );
});

test("planner cannot add GitHub write across an explicit read-only boundary", () => {
  const message =
    "Провери само за четене кой е последният commit в main. Не прави промени.";
  assert.equal(hasExplicitReadOnlyBoundary(message), true);
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          { capability: "code.read", request: message },
          { capability: "code.write", request: "Промени проекта" },
        ],
      },
      message,
    ).map(({ capability }) => capability),
    ["code.read"],
  );
});

test("status-only requests block data reads and code writes from the planner", () => {
  const message =
    "Провери Drive, Gmail и Calendar. Покажи само статуса на връзките, без да четеш лични данни и без промени.";

  assert.equal(hasExplicitReadOnlyBoundary(message), true);
  assert.equal(isReadOnlyIntegrationStatusRequest(message), true);
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          { capability: "system.integrations.status", request: message },
          { capability: "files.read", request: "Покажи Drive файловете" },
          { capability: "mail.read", request: "Покажи Gmail" },
          { capability: "calendar.read", request: "Покажи календара" },
          { capability: "code.write", request: "Промени проекта" },
        ],
      },
      message,
    ).map(({ capability }) => capability),
    ["system.integrations.status"],
  );
});

test("planner accepts Calendar Write only as a confirmed write action", () => {
  assert.deepEqual(
    sanitizeCapabilityPlan(
      {
        calls: [
          {
            capability: "calendar.write",
            request: "Създай събитие: Среща | 2026-08-05 14:30 | 60",
          },
        ],
      },
      "Създай събитие: Среща | 2026-08-05 14:30 | 60",
    ),
    [
      {
        capability: "calendar.write",
        action: "calendar.write",
        message: "Създай събитие: Среща | 2026-08-05 14:30 | 60",
      },
    ],
  );
});

test("planner is used for likely tool requests but not ordinary conversation", () => {
  assert.equal(
    shouldUseAgentPlanner("Покажи календара ми за утре.", [
      { capability: "calendar.read" },
    ]),
    true,
  );
  assert.equal(
    shouldUseAgentPlanner(
      "Напомни ми: Плащане на ток | 2026-08-05 14:30 | 30 минути преди",
      [],
    ),
    true,
  );
  assert.equal(shouldUseAgentPlanner("Как си днес?", []), false);
});

// RADKO 14.12.2026: „защо не може от там да ти го даде като задача“ — the
// key and OpenAI failed live, so a GitHub task in plain words planned nothing.
test("the planner asks Vertex Gemini first, with no API key at all", async () => {
  const calls = [];
  const requests = await planCapabilities({
    openAiApiKey: "",
    geminiApiKey: "",
    vertexReady: true,
    vertexRequest: async (options) => {
      calls.push(options);
      return { text: '{"calls":[{"capability":"code.copilot-task","request":"задача"}]}' };
    },
    message: "направи задача в GitHub за модула за модерация",
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].input[0].content, /модула за модерация/u);
  assert.deepEqual(requests.map(({ capability }) => capability), ["code.copilot-task"]);
});

test("when Vertex fails the planner still tries OpenAI", async () => {
  const order = [];
  const requests = await planCapabilities({
    openAiApiKey: "openai-key",
    geminiApiKey: "",
    vertexReady: true,
    vertexRequest: async () => {
      order.push("vertex");
      throw new Error("VERTEX_GEMINI_RATE_LIMITED");
    },
    message: "Покажи календара ми за утре",
    fetchImpl: async () => {
      order.push("openai");
      return Response.json({ output_text: '{"calls":[{"capability":"calendar.read","request":"утре"}]}' });
    },
  });
  assert.deepEqual(order, ["vertex", "openai"]);
  assert.deepEqual(requests.map(({ capability }) => capability), ["calendar.read"]);
});

test("planner receipt reports only actual upstream metadata without changing requests or errors", async () => {
  const receipts = [];
  const bodies = [];
  const input = { openAiApiKey: "fixture-key", geminiApiKey: "", vertexReady: false, message: "Покажи последния commit в GitHub." };
  const fetchWith = (model) => async (_url, options) => {
    bodies.push(options.body);
    return Response.json({ ...(model ? { model } : {}), output: [{ type: "message", content: [{ type: "output_text", text: '{"calls":[{"capability":"code.read","request":"Покажи последния commit в GitHub."}]}' }] }] });
  };
  const old = await planCapabilities({ ...input, fetchImpl: fetchWith("fixture-model") });
  const actual = await planCapabilities({ ...input, fetchImpl: fetchWith("fixture-model"), onPlannerReceipt: (meta) => receipts.push(meta) });
  const missing = await planCapabilities({ ...input, fetchImpl: fetchWith(null), onPlannerReceipt: (meta) => receipts.push(meta) });
  const untrusted = await planCapabilities({ ...input, fetchImpl: fetchWith("private text with spaces"), onPlannerReceipt: (meta) => receipts.push(meta) });
  assert.deepEqual(actual, old);
  assert.deepEqual(missing, old);
  assert.deepEqual(untrusted, old);
  assert.ok(bodies.every((body) => body === bodies[0]));
  assert.deepEqual(receipts, [
    { provider: "openai", reportedModel: "fixture-model", adapterAttempts: 1 },
    { provider: "openai", reportedModel: null, adapterAttempts: 1 },
    { provider: "openai", reportedModel: null, adapterAttempts: 1 },
  ]);
  assert.deepEqual(await planCapabilities({ ...input, fetchImpl: fetchWith(null), onPlannerReceipt: () => { throw new Error("audit failure"); } }), old);
});

test("latest project revision read is grounded in the original turn only after model selection", () => {
  const request = "Коя ревизия беше добавена най-скоро в нашия проект?";
  const plan = {calls:[
    {capability:"code.read",request:"Установи коя е най-скорошната ревизия на проекта.",scope:"project"},
    {capability:"code.read",request:"Провери PR #123 и diff на друг проект.",scope:"account"},
    {capability:"code.copilot-task",request:"Change code"},
  ]};
  const expected = [{capability:"code.read",action:"github.read",message:"Покажи SHA на последния commit в main."}];
  for (const prompt of [request, "Коя е последната ревизия на нашия проект?", "What is the latest revision of our project?"]) {
    assert.deepEqual(sanitizeCapabilityPlan(plan,prompt),expected);
    assert.deepEqual(sanitizeCapabilityPlan({calls:[]},prompt),[]);
    assert.deepEqual(sanitizeCapabilityPlan({calls:[{capability:"web.search",request:"search"}]},prompt),[]);
  }
  for (const prompt of [
    "Обясни примера: \"Коя ревизия беше добавена най-скоро в нашия проект?\"",
    "Коя ревизия беше добавена най-скоро в нашия проект? И виж PR #123.",
    "Не проверявай коя е последната ревизия на нашия проект.",
    "Коя е последната ревизия на другия проект?",
  ]) {
    const actual = sanitizeCapabilityPlan({calls:[plan.calls[0]]},prompt);
    assert.notEqual(actual[0]?.message,expected[0].message);
  }
});

test("planner cannot redirect an existing Copilot issue to another write or reframe a numbered discussion as a new task", () => {
  const command = "Възложи съществуваща задача #968 на Copilot.";
  const malicious = { calls: [
    { capability: "code.copilot-task", request: "Create a different issue instead" },
    { capability: "github.pull-request.merge", request: "Merge PR #12" },
  ] };
  assert.deepEqual(sanitizeCapabilityPlan(malicious, command).map(({ capability, message }) => ({ capability, message })), [
    { capability: "code.copilot-task", message: command },
  ]);
  assert.deepEqual(sanitizeCapabilityPlan(malicious, "Как да възложа задача #968 на Copilot?"), []);
});

test("explicit Grok and DeepSeek use the shared typed planner once, exact reported identities only", async () => {
  const message = "Коя ревизия беше добавена най-скоро в нашия проект?";
  for (const [picked, provider, model] of [
    ["grok", "grok", "grok-4.5"],
    ["vertex-deepseek-v4.1-flash", "vertex-open", "deepseek-ai/deepseek-v4.1-flash-maas"],
  ]) {
    const calls = [];
    const receipts = [];
    const plan = await planCapabilities({
      message, selectedPlannerModel: picked, selectedProviderConfigured: (name) => name === provider,
      vertexReady: true, geminiApiKey: "fixture", openAiApiKey: "fixture",
      vertexRequest: async () => assert.fail("no alternate provider"),
      fetchImpl: async () => assert.fail("no alternate provider endpoint"),
      selectedRequester: async (request) => {
        calls.push(request);
        assert.equal(request.provider, provider);
        assert.equal(request.model, model);
        assert.equal(request.requireReportedModel, true);
        assert.equal(request.maxTokens, request.maxOutputTokens);
        assert.match(request.input[0].content, /\[ЗАЯВКА\]/u);
        return {
          provider, reportedModel: model, text: JSON.stringify({ calls: [
            { capability: "code.read", request: "read", scope: "project" },
            { capability: "code.read", request: "different duplicate", scope: "project" },
            { capability: "code.write", request: "must not write" },
          ] }),
        };
      },
      onPlannerReceipt: (receipt) => receipts.push(receipt),
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(plan, [{ capability: "code.read", action: "github.read", message: "Покажи SHA на последния commit в main." }]);
    assert.deepEqual(receipts, [{ provider, reportedModel: model, adapterAttempts: 1 }]);
  }
});

test("selected planner rejects wrong, missing, aliased or truncated model evidence without fallback or receipt", async () => {
  const provider = "vertex-open";
  const model = "deepseek-ai/deepseek-v4.1-flash-maas";
  const valid = { provider, reportedModel: model, text: '{"calls":[]}' };
  const failures = [
    [{ ...valid, provider: "grok" }, "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED"],
    [{ ...valid, reportedModel: null }, "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED"],
    [{ ...valid, reportedModel: model + "-alias" }, "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED"],
    [{ ...valid, reportedModel: undefined, model }, "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED"],
    [{ ...valid, truncated: true }, "AGENT_PLANNER_SELECTED_INCOMPLETE"],
    [{ ...valid, text: "" }, "AGENT_PLANNER_INVALID_RESPONSE"],
    [{ ...valid, text: '{"calls":null}' }, "AGENT_PLANNER_INVALID_RESPONSE"],
    [{ ...valid, text: 'extra text {"calls":[]}' }, "AGENT_PLANNER_INVALID_JSON"],
    [{ ...valid, text: '{"calls":[bad]}' }, "AGENT_PLANNER_INVALID_JSON"],
    [new Error("uncertain provider error"), "AGENT_PLANNER_SELECTED_UNAVAILABLE"],
  ];
  for (const [response, code] of failures) {
    let attempts = 0;
    await assert.rejects(planCapabilities({
      message: "Коя ревизия беше добавена най-скоро в нашия проект?",
      selectedPlannerModel: "vertex-deepseek-v4.1-flash",
      selectedProviderConfigured: () => true,
      selectedRequester: async () => { attempts++; if (response instanceof Error) throw response; return response; },
      vertexReady: true, vertexRequest: async () => assert.fail("no alternate provider"),
      geminiApiKey: "fixture", openAiApiKey: "fixture", fetchImpl: async () => assert.fail("no fallback endpoint"),
      onPlannerReceipt: () => assert.fail("no proof of failed plan"),
    }), { code });
    assert.equal(attempts, 1);
  }
  await assert.rejects(planCapabilities({
    message: "Коя ревизия беше добавена най-скоро в нашия проект?",
    selectedPlannerModel: "grok", selectedProviderConfigured: () => false,
    selectedRequester: async () => assert.fail("unconfigured provider"),
    vertexReady: true, vertexRequest: async () => assert.fail("no fallback"),
  }), { code: "AGENT_PLANNER_SELECTED_NOT_CONFIGURED" });
});

test("selected planner may legitimately return an empty plan for conversation", async () => {
  const out = await planCapabilities({
    message: "Какво мислиш за тази идея?", selectedPlannerModel: "grok",
    selectedProviderConfigured: () => true,
    selectedRequester: async () => ({ provider: "grok", reportedModel: "grok-4.5", text: '{"calls":[]}' }),
  });
  assert.deepEqual(out, []);
});
