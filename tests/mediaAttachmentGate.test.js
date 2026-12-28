import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

Object.assign(process.env, {
  NODE_ENV: "test",
  OPENAI_API_KEY: "synthetic-openai-key",
  AI_CORE_PROVIDER: "openai",
  VERTEX_AI_ENABLED: "false",
  GITHUB_REPOSITORY: "radostinvgeorgiev-commits/sunchron-backend",
  GITHUB_SESSION_ENCRYPTION_KEY: "synthetic-media-attachment-gate-key",
});
delete process.env.GEMINI_API_KEY;
const { default: app } = await import("../server.js");
const { createGitHubSession } =
  await import("../src/services/githubOAuthService.js");
const { resetConfirmationsForTests } =
  await import("../src/services/confirmationService.js");
const { prepareMemoryWrite } =
  await import("../src/services/memoryWriteConfirmationService.js");
const { listProfileMemories, saveProfileMemory } =
  await import("../src/services/memoryService.js");
const { resetLocalDocumentStoreForTests } =
  await import("../src/services/localDocumentStore.js");
const profile = () =>
  listProfileMemories({ scope: "personal", ownerId: "primary-user" });
const invalidImage = {
  dataUrl: "data:image/png;base64,AAAA",
  mimeType: "image/png",
};

test("malformed attachment preflight cannot consume a synthetic memory deletion/write confirmation or prepare a write", async () => {
  resetConfirmationsForTests();
  resetLocalDocumentStoreForTests();
  await saveProfileMemory(
    "Факт за синтетично изтриване",
    "test-seed",
    "personal",
    "primary-user",
  );
  const session = await createGitHubSession(
    { access_token: "synthetic-token" },
    async () => Response.json({ login: "radostinvgeorgiev-commits" }),
  );
  const cookie = `synchron_github_session=${session.id}`,
    sessionId = "media-attachment-gate-fixture";
  const send = (message, image) =>
    request(app)
      .post("/chat/chat")
      .set("Cookie", cookie)
      .send({ sessionId, message, ...(image ? { image } : {}) });
  const oldFetch = globalThis.fetch;
  let modelCalls = 0;
  globalThis.fetch = async () => {
    modelCalls++;
    return Response.json({
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "Fixture" }],
        },
      ],
    });
  };
  try {
    const prepared = await send(
      "Потвърждавам изтриването от постоянната памет само на факта: Факт за синтетично изтриване",
    ).expect(200);
    const id = prepared.text.match(
      /Потвърждавам изтриването от постоянната памет:\s*([0-9a-f-]{36})/iu,
    )?.[1];
    assert.ok(id);
    const before = modelCalls;
    const malformedPrepare = await send(
      "Запомни: синтетично непозволено предложение",
      invalidImage,
    ).expect(400);
    assert.doesNotMatch(malformedPrepare.text, /Потвърждавам постоянен запис/u);
    await send(
      `Потвърждавам изтриването от постоянната памет: ${id}`,
      invalidImage,
    ).expect(400);
    assert.equal((await profile()).length, 1);
    const write = await prepareMemoryWrite({
      sessionId,
      ownerId: "primary-user",
      items: [{ fact: "Факт за синтетичен запис", scope: "personal" }],
    });
    await send(
      `Потвърждавам постоянен запис: ${write.confirmationId}`,
      invalidImage,
    ).expect(400);
    assert.equal(modelCalls, before);
    assert.deepEqual(
      (await profile()).map((x) => x.fact),
      ["Факт за синтетично изтриване"],
    );
    // The same exact one-time authorities are still valid for a clean request.
    const deleted = await send(
      `Потвърждавам изтриването от постоянната памет: ${id}`,
    ).expect(200);
    assert.match(deleted.text, /Забравих/u);
    assert.deepEqual(await profile(), []);
    const written = await send(
      `Потвърждавам постоянен запис: ${write.confirmationId}`,
    ).expect(200);
    assert.match(written.text, /Запомних/u);
    assert.deepEqual(
      (await profile()).map((x) => x.fact),
      ["Факт за синтетичен запис"],
    );
  } finally {
    globalThis.fetch = oldFetch;
  }
});
