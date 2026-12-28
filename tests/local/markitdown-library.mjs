// Explicitly local synthetic integration. Not part of npm test or production.
// MARKITDOWN_PYTHON=/path/to/optional/venv/bin/python node tests/local/markitdown-library.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { createLocalDocumentStore } from "../../src/services/localDocumentStore.js";
import { createKnowledgeFilesService } from "../../src/services/knowledgeFilesService.js";
import { createKnowledgeFilesRouter } from "../../src/routes/knowledgeFilesRouter.js";

const script = fileURLToPath(
  new URL("../../tools/markitdown-offline/sandbox.py", import.meta.url),
);
const python = process.env.MARKITDOWN_PYTHON;
assert.ok(python, "Set MARKITDOWN_PYTHON to the existing pinned local venv");

function pdf(marker) {
  const stream = `BT /F1 12 Tf 20 100 Td (${marker}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let source = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((value, i) => {
    offsets.push(Buffer.byteLength(source));
    source += `${i + 1} 0 obj\n${value}\nendobj\n`;
  });
  const xref = Buffer.byteLength(source);
  source += `xref\n0 6\n0000000000 65535 f \n${offsets.map((x) => String(x).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source);
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function preview(marker) {
  const source = pdf(marker);
  const result = spawnSync(
    python,
    ["-I", script, "--format", "pdf", "--mime", "application/pdf"],
    {
      input: source,
      encoding: "utf8",
      timeout: 30000,
      env: { HOME: "/tmp", LANG: "C.UTF-8" },
      maxBuffer: 256 * 1024,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, "preview_only");
  assert.equal(receipt.executionIsolation, "local-linux-namespaces-seccomp");
  assert.equal(receipt.inputSha256, sha(source));
  assert.equal(receipt.markdownSha256, sha(receipt.markdown));
  assert.ok(receipt.markdown.includes(marker));
  return receipt;
}

const providerAttempts = [];
const savedFetch = globalThis.fetch;
globalThis.fetch = async (..._args) => {
  providerAttempts.push("network");
  throw new Error("No external requests in local integration");
};
try {
  const ownerA = "synthetic-markitdown-owner-alpha";
  const ownerB = "synthetic-markitdown-member-beta";
  const service = createKnowledgeFilesService({
    store: createLocalDocumentStore(),
    searchByEmbedding: async () => [],
  });
  let aiDocumentCalls = 0;
  const app = express().use(express.json());
  // Fixture-only identities; production server mounts requireOwnerSession.
  app.use(
    "/api/knowledge-files",
    (req, res, next) => {
      const role = req.get("X-Test-Role");
      if (!["owner", "member"].includes(role)) return res.status(401).end();
      req.owner = { role, memoryOwnerId: role === "owner" ? ownerA : ownerB };
      next();
    },
    createKnowledgeFilesRouter({
      service,
      readDocument: async () => {
        aiDocumentCalls++;
        throw new Error("No priced PDF fallback");
      },
    }),
  );
  const api = request(app);
  const url = "/api/knowledge-files";
  const markerA = "Synthetic Alpha only document 47.31 EUR";
  const markerB = "Synthetic Beta only document 46.31 EUR";
  const a = preview(markerA);
  const b = preview(markerB);
  assert.ok(!b.markdown.includes("Alpha"));
  // Merely converting did not import under either account.
  await api.get(url).expect(401);
  assert.deepEqual(
    (await api.get(url).set("X-Test-Role", "owner").expect(200)).body.files,
    [],
  );
  assert.deepEqual(
    (await api.get(url).set("X-Test-Role", "member").expect(200)).body.files,
    [],
  );
  // Simulate each human reviewing and explicitly posting their own text to
  // the existing route; no new endpoint, account write or automatic memory.
  const first = (
    await api
      .post(url)
      .set("X-Test-Role", "owner")
      .send({ name: "Alpha review.md", text: a.markdown })
      .expect(201)
  ).body.file;
  const second = (
    await api
      .post(url)
      .set("X-Test-Role", "member")
      .send({ name: "Beta review.md", text: b.markdown })
      .expect(201)
  ).body.file;
  assert.notEqual(first.id, second.id);
  assert.deepEqual(
    (await api.get(url).set("X-Test-Role", "owner").expect(200)).body.files.map(
      (x) => x.id,
    ),
    [first.id],
  );
  assert.deepEqual(
    (
      await api.get(url).set("X-Test-Role", "member").expect(200)
    ).body.files.map((x) => x.id),
    [second.id],
  );
  assert.match(
    JSON.stringify(await service.search(ownerA, "Synthetic Alpha only")),
    /Alpha only document 47\.31/,
  );
  assert.doesNotMatch(
    JSON.stringify(await service.search(ownerB, "Synthetic Alpha only")),
    /Alpha only document/,
  );
  assert.match(
    JSON.stringify(await service.search(ownerB, "Synthetic Beta only")),
    /Beta only document 46\.31/,
  );
  assert.equal(
    (
      await api
        .delete(url + "/" + first.id)
        .set("X-Test-Role", "member")
        .expect(200)
    ).body.removed,
    false,
  );
  assert.equal(await service.clear(ownerA), 1);
  assert.deepEqual(await service.list(ownerA), []);
  assert.equal((await service.list(ownerB)).length, 1);
  assert.equal(aiDocumentCalls, 0);
  assert.deepEqual(providerAttempts, []);
  console.log(
    "PASS independent preview hashes; no auto import; own text save, owner/member read/search/delete isolation; zero priced PDF fallback/provider requests.",
  );
} finally {
  globalThis.fetch = savedFetch;
}
