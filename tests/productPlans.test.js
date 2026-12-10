import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  createProductPlansService,
  productAccountId,
  ACCOUNT_COLLECTION,
} from "../src/services/productPlansService.js";
import {
  verifyPaymentEvent,
  createProductCheckout,
  paymentsEnabled,
} from "../src/services/productPaymentService.js";
import {
  registerUser,
  isUserRegistrationEnabled,
  signInUser,
} from "../src/services/userAuthService.js";
const member = { role: "member", memoryOwnerId: "identity-platform:one" };
const other = { role: "member", memoryOwnerId: "identity-platform:two" };
const now = () => Date.UTC(2026, 10, 21);
function memoryStore() {
  const rows = new Map();
  let version = 0;
  return {
    async get(c, id) {
      const row = rows.get(c + "/" + id);
      return row ? structuredClone(row) : null;
    },
    async commitOperations(ops) {
      for (const op of ops) {
        const row = rows.get(op.collection + "/" + op.id);
        if (
          (op.createOnly && row) ||
          (op.updateTime && row?.updateTime !== op.updateTime)
        ) {
          const e = new Error("conflict");
          e.upstreamStatus = 409;
          throw e;
        }
      }
      for (const op of ops)
        rows.set(op.collection + "/" + op.id, {
          data: structuredClone(op.data),
          updateTime: String(++version),
        });
    },
    rows,
  };
}
test("concurrent usage cannot overspend or cross user boundaries", async () => {
  const store = memoryStore();
  const service = createProductPlansService({ store, now });
  for (let i = 0; i < 5; i += 1) await service.reserve(member, 18);
  await service.reserve(member, 7);
  const results = await Promise.allSettled(
    Array.from({ length: 3 }, () => service.reserve(member, 2)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await service.usage(member)).remaining, 1);
  assert.equal((await service.usage(other)).remaining, 100);
  assert.ok(
    store.rows.has(ACCOUNT_COLLECTION + "/" + productAccountId(member)),
  );
});
test("shared capacity cap is atomic across accounts and fails closed on storage failure", async () => {
  const store = memoryStore();
  const service = createProductPlansService({
    store,
    now,
    env: { PUBLIC_AI_DAILY_CREDIT_CAP: "3" },
  });
  const r = await Promise.allSettled([
    service.reserve(member, 3),
    service.reserve(other, 3),
  ]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    r.find((x) => x.status === "rejected").reason.code,
    "AI_CAPACITY_LIMIT",
  );
  const broken = createProductPlansService({
    store: {
      get: async () => {
        throw new Error("offline");
      },
    },
    now,
  });
  await assert.rejects(() => broken.reserve(member, 3), /offline/);
});
function paidSession() {
  return {
    id: "cs_live_purchase",
    mode: "payment",
    payment_status: "paid",
    currency: "eur",
    amount_total: 299,
    metadata: { account: productAccountId(member), plan: "personal" },
  };
}
test("paid fulfillment is idempotent, validates amounts and never trusts a browser return", async () => {
  const store = memoryStore();
  const service = createProductPlansService({ store, now });
  const session = paidSession();
  await Promise.all([service.fulfill(session), service.fulfill(session)]);
  assert.equal((await service.usage(member)).remaining, 400);
  assert.equal((await service.usage(other)).remaining, 100);
  await assert.rejects(
    () => service.fulfill({ ...session, amount_total: 1 }),
    (e) => e.code === "PAYMENT_INVALID",
  );
  await assert.rejects(
    () => service.fulfill({ ...session, payment_status: "unpaid" }),
    (e) => e.code === "PAYMENT_INVALID",
  );
});
test("the free allocation renews every 30 days; paid credits add to it", async () => {
  const store = memoryStore();
  let clock = now();
  const service = createProductPlansService({ store, now: () => clock });
  for (let i = 0; i < 5; i += 1) await service.reserve(member, 18);
  await service.reserve(member, 10);
  await assert.rejects(
    () => service.reserve(member, 1),
    (e) => e.code === "AI_CREDITS_EXHAUSTED",
  );
  clock += 31 * 86400000;
  assert.equal((await service.usage(member)).remaining, 100);
  await service.reserve(member, 1);
  assert.equal((await service.usage(member)).remaining, 99);
  await service.fulfill(paidSession());
  assert.equal((await service.usage(member)).remaining, 399);
});

test("an expired paid plan falls back to the free allocation", async () => {
  const store = memoryStore();
  store.rows.set(ACCOUNT_COLLECTION + "/" + productAccountId(member), {
    data: { plan: "personal", remaining: 5, expiresAt: now() - 1, createdAt: now() },
    updateTime: "old",
  });
  const service = createProductPlansService({ store, now });
  const usage = await service.usage(member);
  assert.equal(usage.plan, "free");
  assert.equal(usage.remaining, 100);
});
test("webhook signatures reject tampering and old timestamps", () => {
  const env = { STRIPE_WEBHOOK_SECRET: "whsec_test" };
  const body = Buffer.from('{"type":"checkout.session.completed"}');
  const t = String(now() / 1000);
  const sig = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET)
    .update(t + ".")
    .update(body)
    .digest("hex");
  assert.equal(
    verifyPaymentEvent(body, `t=${t},v1=${sig}`, env, now()).type,
    "checkout.session.completed",
  );
  assert.throws(() =>
    verifyPaymentEvent(Buffer.from("{}"), `t=${t},v1=${sig}`, env, now()),
  );
  assert.throws(() =>
    verifyPaymentEvent(body, `t=${t},v1=${sig}`, env, now() + 301000),
  );
});
test("checkout is disabled until merchant, economics and payment configuration are ready", async () => {
  assert.equal(paymentsEnabled({}), false);
  await assert.rejects(
    () => createProductCheckout(member, "personal", { env: {} }),
    (e) => e.code === "PAYMENTS_NOT_CONFIGURED",
  );
  const env = {
    PRODUCT_PAYMENTS_ENABLED: "true",
    STRIPE_SECRET_KEY: "sk_live_test",
    STRIPE_WEBHOOK_SECRET: "whsec_test",
    PRODUCT_MERCHANT_READY: "true",
    PRODUCT_UNIT_ECONOMICS_APPROVED: "true",
  };
  let request;
  const result = await createProductCheckout(member, "personal", {
    env,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        json: async () => ({ url: "https://checkout.stripe.com/c/pay/test" }),
      };
    },
  });
  const params = new URLSearchParams(request.options.body);
  assert.equal(params.get("line_items[0][price_data][unit_amount]"), "299");
  assert.equal(params.get("mode"), "payment");
  assert.equal(params.get("metadata[account]"), productAccountId(member));
  assert.equal(result.url, "https://checkout.stripe.com/c/pay/test");
  await assert.rejects(
    () => createProductCheckout(member, "invented", { env }),
    (e) => e.code === "PLAN_INVALID",
  );
});
test("production public registration needs no invite and cannot recover and reapprove an existing user", async () => {
  const env = {
    NODE_ENV: "production",
    IDENTITY_PLATFORM_PROJECT_ID: "test-project",
    IDENTITY_PLATFORM_API_KEY: "public-api-key",
    USER_SESSION_ENCRYPTION_KEY: "secret-with-more-than-sixteen-characters",
  };
  let approved = 0;
  let recovered = 0;
  const client = {
    auth: {
      signUp: async () => ({
        data: {
          user: { id: "new", email: "x@example.com" },
          session: null,
          confirmationRequired: true,
        },
      }),
      signInWithPassword: async () => {
        recovered++;
        return {};
      },
    },
  };
  const result = await registerUser(
    { email: "x@example.com", password: "safe-password", displayName: "X" },
    { env, client, approveAccess: async () => approved++ },
  );
  assert.equal(approved, 1);
  assert.equal(result.confirmationRequired, true);
  assert.equal(recovered, 0);
  client.auth.signUp = async () => ({ error: { status: 422 }, data: null });
  await assert.rejects(() =>
    registerUser(
      { email: "x@example.com", password: "safe-password" },
      { env, client, approveAccess: async () => approved++ },
    ),
  );
  assert.equal(approved, 1);
  assert.equal(recovered, 0);
});

// All low-level provider calls must inherit a per-request budget, including
// council advisors and fallback attempts. Owners keep their original flow.
test("public budgets cap provider output and charge each attempt before network I/O", async () => {
  const {
    createPublicAiBudgetContext,
    publicAiOutputLimit,
    reservePublicAiCall,
  } = await import("../src/services/publicAiBudget.js");
  const {
    requestOpenAIResponse,
    requestGeminiResponse,
    requestGrokResponse,
    requestClaudeResponse,
  } = await import("../src/services/novariumService.js");
  let reserved = 0,
    calls = 0;
  const middleware = createPublicAiBudgetContext({
    reserve: async (identity, credits) => {
      assert.equal(identity, member);
      reserved += credits;
    },
  });
  await middleware({ owner: member }, {}, async () => {
    assert.equal(publicAiOutputLimit(), 1024);
    for (const [provider, invoke] of [
      ["openai", requestOpenAIResponse],
      ["gemini", requestGeminiResponse],
      ["grok", requestGrokResponse],
      ["claude", requestClaudeResponse],
    ]) {
      await invoke({
        apiKey: "test",
        input: [{ role: "user", content: "Hello" }],
        fetchImpl: async (_url, opts) => {
          calls++;
          assert.ok(reserved >= calls, `expected reserved (${reserved}) >= calls (${calls})`);
          const body = JSON.parse(opts.body);
          const max =
            body.max_output_tokens ||
            body.max_tokens ||
            body.generationConfig?.maxOutputTokens;
          assert.equal(max, 1024);
          const payload =
            provider === "openai"
              ? { output_text: "ok" }
              : provider === "gemini"
                ? { candidates: [{ content: { parts: [{ text: "ok" }] } }] }
                : provider === "grok"
                  ? { choices: [{ message: { content: "ok" } }] }
                  : { content: [{ type: "text", text: "ok" }] };
          return { ok: true, json: async () => payload };
        },
      });
    }
    await assert.rejects(
      () => reservePublicAiCall("x".repeat(32001)),
      (e) => e.code === "AI_CONTEXT_LIMIT",
    );
    await reservePublicAiCall("short");
    await reservePublicAiCall("short");
    await assert.rejects(
      () => reservePublicAiCall("short"),
      (e) => e.code === "AI_ATTEMPT_LIMIT",
    );
  });
  assert.equal(publicAiOutputLimit(), null);
  await middleware({ owner: { role: "owner" } }, {}, async () => {
    await reservePublicAiCall("x".repeat(32001));
    assert.equal(publicAiOutputLimit(), null);
  });
  assert.equal(reserved, 9);
});

// A call can ask for its own output cap (the site's short checks run
// outside a member's budget); inside a member's request the smaller cap wins.
test("a call's own output cap is sent, and inside a member request the smaller cap wins", async () => {
  const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
  const { requestOpenAIResponse, requestGeminiResponse } = await import("../src/services/novariumService.js");
  const sent = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    sent.push(body.max_output_tokens ?? body.generationConfig?.maxOutputTokens ?? null);
    return String(url).includes("models/")
      ? { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }) }
      : { ok: true, json: async () => ({ output_text: "ok" }) };
  };
  const input = [{ role: "user", content: "Hello" }];
  const both = async (options) => {
    await requestOpenAIResponse({ apiKey: "test", input, fetchImpl, ...options });
    await requestGeminiResponse({ apiKey: "test", input, fetchImpl, ...options });
  };
  await both({});
  await both({ maxOutputTokens: 512 });
  await both({ maxOutputTokens: 0 });
  const middleware = createPublicAiBudgetContext({ reserve: async () => {} });
  await middleware({ owner: member }, {}, async () => {
    await both({ maxOutputTokens: 512 });
    await both({ maxOutputTokens: 4096 });
  });
  assert.deepEqual(sent, [null, null, 512, 512, null, null, 512, 512, 1024, 1024]);
});

// A member's long conversation keeps going: the oldest turns are left out
// instead of the request stopping with "Контекстът е твърде дълъг".
test("a long member conversation drops its oldest turns and still answers", async () => {
  const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
  const { requestAiResponse } = await import("../src/services/novariumService.js");
  const reply = "Подробен отговор с план и стъпки. ".repeat(80);
  const input = [{ role: "system", content: "Правила на аватара." }];
  for (let turn = 0; turn < 12; turn++) {
    input.push({ role: "user", content: `Въпрос ${turn}` });
    input.push({ role: "assistant", content: reply });
  }
  input.push({ role: "user", content: "Последен въпрос" });
  assert.ok(JSON.stringify(input).length > 32000);
  const middleware = createPublicAiBudgetContext({ reserve: async () => {} });
  let sent;
  await middleware({ owner: member }, {}, async () => {
    const result = await requestAiResponse({
      provider: "claude",
      apiKey: "test",
      input,
      fetchImpl: async (_url, opts) => {
        sent = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ content: [{ type: "text", text: "ok" }] }) };
      },
    });
    assert.equal(result.text, "ok");
  });
  assert.equal(sent.system, "Правила на аватара.");
  assert.equal(sent.messages.at(-1).content, "Последен въпрос");
  assert.equal(sent.messages[0].role, "user");
  assert.ok(JSON.stringify(sent).length <= 33000);
  assert.ok(sent.messages.length > 3, "keeps the recent turns");
  // The owner's request is not trimmed.
  let ownerSent;
  await createPublicAiBudgetContext()({ owner: { role: "owner" } }, {}, async () => {
    await requestAiResponse({
      provider: "claude",
      apiKey: "test",
      input,
      fetchImpl: async (_url, opts) => {
        ownerSent = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ content: [{ type: "text", text: "ok" }] }) };
      },
    });
  });
  assert.equal(ownerSent.messages.length, 25);
});

test("legacy free accounts get the starter difference exactly once", async () => {
  const store = memoryStore();
  const id = productAccountId(member);
  store.rows.set(ACCOUNT_COLLECTION + "/" + id, {
    data: { plan: "free", remaining: 4, expiresAt: now() + 86400000, createdAt: now() },
    updateTime: "legacy",
  });
  const service = createProductPlansService({ store, now });
  assert.equal((await service.usage(member)).remaining, 94);
  await service.reserve(member, 3);
  assert.equal((await service.usage(member)).remaining, 91);
  assert.equal(store.rows.get(ACCOUNT_COLLECTION + "/" + id).data.starterCredits, 100);
  await service.reserve(member, 3);
  assert.equal((await service.usage(member)).remaining, 88);
});

test("paid accounts are not topped up by the starter change", async () => {
  const store = memoryStore();
  const id = productAccountId(member);
  store.rows.set(ACCOUNT_COLLECTION + "/" + id, {
    data: { plan: "personal", remaining: 50, expiresAt: now() + 86400000, createdAt: now() },
    updateTime: "paid",
  });
  const service = createProductPlansService({ store, now });
  assert.equal((await service.usage(member)).remaining, 50);
});

test("the shared cap lets about 30–50 people use AI on the same day", async () => {
  const { PUBLIC_DAILY_CREDIT_CAP, PUBLIC_MONTHLY_CREDIT_CAP } = await import(
    "../src/services/productPlansService.js"
  );
  assert.equal(PUBLIC_DAILY_CREDIT_CAP, 1000);
  assert.equal(PUBLIC_MONTHLY_CREDIT_CAP, 10_000);
  const store = memoryStore();
  const service = createProductPlansService({ store, now });
  // 301 units in one day: the old cap of 300 stopped everybody here.
  for (let person = 0; person < 4; person++) {
    const someone = { role: "member", memoryOwnerId: `identity-platform:busy-${person}` };
    for (let turn = 0; turn < 25; turn++) await service.reserve(someone, 3);
  }
  await service.reserve(other, 1);
});

test("a refund gives one reservation back once, only to its own account", async () => {
  const store = memoryStore();
  const service = createProductPlansService({ store, now });
  const id = await service.reserve(member, 100);
  assert.equal(typeof id, "string");
  assert.equal((await service.usage(member)).remaining, 0);
  assert.equal(await service.refund(other, id), false);
  assert.equal(await service.refund(member, id), true);
  assert.equal(await service.refund(member, id), false);
  assert.equal((await service.usage(member)).remaining, 100);
  await assert.rejects(() => service.reserve(member, 101), { code: "PRODUCT_UNAVAILABLE" });
});
