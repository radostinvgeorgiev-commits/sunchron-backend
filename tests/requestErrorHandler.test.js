import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import express from "express";
import request from "supertest";
import { requestErrorHandler } from "../src/middleware/requestErrorHandler.js";

process.env.NODE_ENV = "test";
const { default: app } = await import("../server.js");

// Collects everything written to console.error while `work` runs.
async function captureErrors(work) {
  const original = console.error;
  const lines = [];
  console.error = (...args) => {
    lines.push(
      args
        .map((value) =>
          typeof value === "string" ? value : JSON.stringify(value) ?? String(value),
        )
        .join(" "),
    );
  };
  try {
    return { result: await work(), lines };
  } finally {
    console.error = original;
  }
}

function fakeResponse({ headersSent = false } = {}) {
  return {
    headersSent,
    statusCode: null,
    body: null,
    ended: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    end() {
      this.ended = true;
    },
    destroy() {
      this.destroyed = true;
    },
  };
}

test("a broken JSON body gets a plain answer and never reaches the log", async () => {
  const secret = "parola-ne-se-pishe-v-dnevnika-42";
  const { result: response, lines } = await captureErrors(() =>
    request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(`{"email":"a@example.com","password":"${secret}"`),
  );

  assert.equal(response.status, 400);
  assert.deepEqual(response.body, {
    error: "Заявката не може да бъде прочетена.",
    code: "REQUEST_BODY_INVALID",
  });
  assert.ok(
    lines.some((line) => line.startsWith("[Request] Failure")),
    "the failure is still logged, by kind",
  );
  for (const line of lines) {
    assert.equal(line.includes(secret), false, "the request text is not logged");
    assert.equal(line.includes("a@example.com"), false, "the request text is not logged");
  }
});

test("a body over the limit gets its own answer", () => {
  const res = fakeResponse();
  const error = Object.assign(new Error("request entity too large"), {
    status: 413,
    type: "entity.too.large",
  });
  const original = console.error;
  console.error = () => {};
  try {
    requestErrorHandler(error, {}, res, () => {});
  } finally {
    console.error = original;
  }
  assert.equal(res.statusCode, 413);
  assert.deepEqual(res.body, {
    error: "Заявката е твърде голяма.",
    code: "REQUEST_BODY_INVALID",
  });
});

test("any other failure answers 500 and logs only the kind of error", async () => {
  const res = fakeResponse();
  const error = new Error("connection to db://user:secret@host failed");
  const { lines } = await captureErrors(() =>
    requestErrorHandler(error, {}, res, () => {}),
  );
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, {
    error: "Действието временно не е достъпно. Опитай отново.",
    code: "REQUEST_FAILED",
  });
  assert.equal(lines.join("\n").includes("secret"), false);
});

test("an answer that has already started is cut off, so a short one never looks whole", async () => {
  const res = fakeResponse({ headersSent: true });
  await captureErrors(() =>
    requestErrorHandler(new Error("late failure"), {}, res, () => {}),
  );
  assert.equal(res.destroyed, true);
  assert.equal(res.ended, false);
  assert.equal(res.statusCode, null);
  assert.equal(res.body, null);

  // A real answer that fails halfway: the client gets a broken answer.
  const half = express();
  half.get("/half", (_req, response, next) => {
    response.setHeader("Content-Type", "application/json");
    response.write('{"items":[1,2');
    next(new Error("late failure"));
  });
  half.use(requestErrorHandler);
  const server = http.createServer(half);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { result: outcome, lines } = await captureErrors(
      () =>
        new Promise((resolve) => {
          http
            .get(`http://127.0.0.1:${server.address().port}/half`, (response) => {
              let body = "";
              response.setEncoding("utf8");
              response.on("data", (chunk) => {
                body += chunk;
              });
              response.on("end", () => resolve({ complete: response.complete, body }));
              response.on("error", () => resolve({ complete: false, body }));
            })
            .on("error", () => resolve({ complete: false, body: "" }));
        }),
    );
    assert.equal(outcome.complete, false);
    assert.equal(lines.join("\n").includes("late failure"), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
