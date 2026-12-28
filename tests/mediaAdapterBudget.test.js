import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createRequireOwnerSession } from "../src/middleware/ownerAuth.js";
import { createVoiceRouter } from "../src/routes/voiceRouter.js";
import { createKnowledgeFilesRouter } from "../src/routes/knowledgeFilesRouter.js";
import { transcribeVoice } from "../src/services/voiceTranscriptionService.js";
import { analyzeImage } from "../src/services/imageService.js";
import {
  createPublicAiBudgetContext,
  runPublicAiMediaAdapter,
  reservePublicAiCall,
  publicAiOutputLimit,
} from "../src/services/publicAiBudget.js";
import { ProductError } from "../src/services/productPlansService.js";

const env = {
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "project-123",
  VERTEX_AI_LOCATION: "global",
  VERTEX_AI_MODEL: "gemini-2.5-flash",
};
const authClient = {
  getRequestHeaders: async () => ({ Authorization: "Bearer synthetic" }),
};
const member = {
  id: "synthetic-member",
  role: "member",
  memoryOwnerId: "identity-platform:synthetic-member",
};
const owner = {
  id: "synthetic-owner",
  role: "owner",
  memoryOwnerId: "primary-user",
};
const wave = Buffer.alloc(1000);
wave.write("RIFF", 0);
wave.writeUInt32LE(wave.length - 8, 4);
wave.write("WAVE", 8);
const audio = {
  audio: wave.toString("base64"),
  mimeType: "audio/wav",
  language: "bg",
};
const pdf = "data:application/pdf;base64,JVBERi0xLjQK";
const image = { dataUrl: pdf, mimeType: "application/pdf" };
const vertexOptions = {
  env,
  authClient,
  geminiAccessKey: "",
  claudeAccessKey: "",
  modelAccessKey: "",
};
const reply = () =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Fixture 47.31 EUR" }] } }],
    }),
    { status: 200 },
  );

function fixture({ deny = false, response = reply } = {}) {
  const reserve = [],
    calls = [],
    stored = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return response(url, init);
  };
  const auth = createRequireOwnerSession({
    getUserSession: async (cookie) =>
      cookie === "synthetic=member"
        ? { user: member }
        : cookie === "synthetic=owner"
          ? { user: owner }
          : null,
    getSession: async () => null,
  });
  const budget = createPublicAiBudgetContext({
    reserve: async (identity, units, details) => {
      reserve.push({ identity: identity.memoryOwnerId, units, ...details });
      if (deny)
        throw new ProductError(
          "Няма достатъчно единици.",
          "INSUFFICIENT_CREDITS",
          402,
        );
    },
  });
  const app = express();
  app.use(express.json(), auth, budget);
  app.use(
    "/api/voice",
    createVoiceRouter({
      transcribe: (body) =>
        transcribeVoice(body, { env, authClient, fetchImpl }),
    }),
  );
  app.use(
    "/api/knowledge-files",
    createKnowledgeFilesRouter({
      service: {
        add: async (id, file) => {
          stored.push({ id, file });
          return file;
        },
      },
      readDocument: (opts) =>
        analyzeImage({ ...opts, ...vertexOptions, fetchImpl }),
    }),
  );
  return { api: request(app), reserve, calls, stored };
}
test("actual authenticated mounted voice and PDF Vertex paths reserve exactly 1 and 2 units for member, zero for owner", async () => {
  const { api, reserve, calls, stored } = fixture();
  const voice = await api
    .post("/api/voice/transcribe")
    .set("Cookie", "synthetic=member")
    .send(audio)
    .expect(200);
  assert.equal(voice.body.text, "Fixture 47.31 EUR");
  assert.deepEqual(
    reserve.map((x) => x.units),
    [1],
  );
  await api
    .post("/api/knowledge-files")
    .set("Cookie", "synthetic=member")
    .send({ name: "fixture.pdf", pdf })
    .expect(201);
  assert.deepEqual(
    reserve.map((x) => x.units),
    [1, 2],
  );
  assert.ok(
    reserve.every(
      (x) =>
        x.identity === member.memoryOwnerId && x.provider === "vertex-gemini",
    ),
  );
  assert.equal(stored[0].id, member.memoryOwnerId);
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every((x) => x.body.generationConfig.maxOutputTokens === 1024),
  );
  await api
    .post("/api/voice/transcribe")
    .set("Cookie", "synthetic=owner")
    .send(audio)
    .expect(200);
  await api
    .post("/api/knowledge-files")
    .set("Cookie", "synthetic=owner")
    .send({ name: "fixture.pdf", pdf })
    .expect(201);
  assert.deepEqual(
    reserve.map((x) => x.units),
    [1, 2],
  );
  assert.equal(stored[1].id, owner.memoryOwnerId);
  assert.equal(calls.length, 4);
});
test("anonymous or malformed voice/PDF requests never reserve or dispatch", async () => {
  const { api, reserve, calls, stored } = fixture();
  await api.post("/api/voice/transcribe").send(audio).expect(401);
  await api
    .post("/api/knowledge-files")
    .send({ name: "fixture.pdf", pdf })
    .expect(401);
  await api
    .post("/api/voice/transcribe")
    .set("Cookie", "synthetic=member")
    .send({ ...audio, audio: "!!!!" + audio.audio })
    .expect(400);
  await api
    .post("/api/voice/transcribe")
    .set("Cookie", "synthetic=member")
    .send({ ...audio, mimeType: "audio/mp4" })
    .expect(415);
  await api
    .post("/api/knowledge-files")
    .set("Cookie", "synthetic=member")
    .send({ name: "invalid.pdf", pdf: "data:application/pdf;base64,AAAA" })
    .expect(400);
  assert.deepEqual([reserve, calls, stored], [[], [], []]);
});
test("member denial is truthful, attempts no provider or fallback and saves no file", async () => {
  const { api, reserve, calls, stored } = fixture({ deny: true });
  for (const [path, body] of [
    ["/api/voice/transcribe", audio],
    ["/api/knowledge-files", { name: "fixture.pdf", pdf }],
  ]) {
    const res = await api
      .post(path)
      .set("Cookie", "synthetic=member")
      .send(body)
      .expect(402);
    assert.equal(res.body.code, "INSUFFICIENT_CREDITS");
  }
  assert.deepEqual(
    reserve.map((x) => x.units),
    [1, 2],
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(stored, []);
});
test("one-shot media receipt preserves public cap and rejects duplicate or substituted adapter calls", async () => {
  const reserves = [];
  await createPublicAiBudgetContext({
    reserve: async (_owner, units) => reserves.push(units),
  })({ owner: member }, {}, async () => {
    await runPublicAiMediaAdapter(
      "voice",
      "vertex-gemini",
      env.VERTEX_AI_MODEL,
      [],
      async () => {
        assert.equal(publicAiOutputLimit(), 1024);
        await reservePublicAiCall([], "vertex-gemini", env.VERTEX_AI_MODEL);
        await assert.rejects(
          () => reservePublicAiCall([], "vertex-gemini", env.VERTEX_AI_MODEL),
          { code: "AI_MEDIA_RESERVATION_MISMATCH" },
        );
      },
    );
    await runPublicAiMediaAdapter(
      "file",
      "vertex-gemini",
      env.VERTEX_AI_MODEL,
      [],
      async () => {
        await assert.rejects(
          () => reservePublicAiCall([], "gemini", env.VERTEX_AI_MODEL),
          { code: "AI_MEDIA_RESERVATION_MISMATCH" },
        );
      },
    );
    await assert.rejects(
      () =>
        runPublicAiMediaAdapter(
          "file",
          "vertex-gemini",
          env.VERTEX_AI_MODEL,
          [{ role: "user", content: "x".repeat(33000) }],
          () => assert.fail("no dispatch"),
        ),
      { code: "AI_CONTEXT_LIMIT" },
    );
    await reservePublicAiCall([], "gemini", "normal-text");
  });
  assert.deepEqual(reserves, [1, 2, 1]);
});
// Only the exact global Vertex fixture host is expected in these tests.
// Parse the URL; lookalike domains, query strings and user info are not hosts.
function isGlobalVertexFixtureUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "aiplatform.googleapis.com" &&
      !url.username &&
      !url.password &&
      !url.port
    );
  } catch {
    return false;
  }
}
test("Vertex fixture URL distinguishes exact HTTPS host from lookalikes", () => {
  assert.equal(
    isGlobalVertexFixtureUrl(
      "https://aiplatform.googleapis.com/v1/projects/synthetic",
    ),
    true,
  );
  for (const value of [
    "https://aiplatform.googleapis.com.evil.invalid/x",
    "https://evil.invalid/?host=aiplatform.googleapis.com",
    "https://aiplatform.googleapis.com@evil.invalid/x",
    "http://aiplatform.googleapis.com/x",
    "https://evil.invalid/aiplatform.googleapis.com",
  ])
    assert.equal(isGlobalVertexFixtureUrl(value), false);
});

test("no automatic paid provider fallback after ambiguous Vertex result or member known rejection", async () => {
  for (const [identity, status] of [
    [member, 429],
    [member, 500],
    [owner, 500],
  ]) {
    const reserves = [],
      calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      if (!isGlobalVertexFixtureUrl(url))
        assert.fail("unexpected second provider");
      return new Response(JSON.stringify({ error: { status: "FIXTURE" } }), {
        status,
      });
    };
    await createPublicAiBudgetContext({
      reserve: async (_id, units) => reserves.push(units),
    })({ owner: identity }, {}, async () => {
      await assert.rejects(
        () =>
          analyzeImage({
            image,
            ...vertexOptions,
            geminiAccessKey: "synthetic",
            fetchImpl,
          }),
        { code: "VISION_UPSTREAM_ERROR" },
      );
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(reserves, identity.role === "member" ? [2] : []);
  }
  const { api, reserve, calls } = fixture({
    response: () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [] } }] }),
        { status: 200 },
      ),
  });
  const voice = await api
    .post("/api/voice/transcribe")
    .set("Cookie", "synthetic=member")
    .send(audio)
    .expect(422);
  assert.equal(voice.body.code, "VOICE_NO_TEXT");
  assert.deepEqual(
    reserve.map((x) => x.units),
    [1],
  );
  assert.equal(calls.length, 1);
});

test("direct Gemini file path preserves advertised member 2 units and output cap when Vertex is not configured", async () => {
  const reserves = [],
    bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return reply();
  };
  for (const identity of [member, owner]) {
    await createPublicAiBudgetContext({
      reserve: async (_id, units) => reserves.push(units),
    })({ owner: identity }, {}, async () => {
      await analyzeImage({
        image,
        env: {},
        geminiAccessKey: "synthetic",
        claudeAccessKey: "",
        modelAccessKey: "",
        fetchImpl,
      });
    });
  }
  assert.deepEqual(reserves, [2]);
  assert.equal(bodies[0].generationConfig.maxOutputTokens, 1024);
  assert.equal(bodies[1].generationConfig, undefined);
});
