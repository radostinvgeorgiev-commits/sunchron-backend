import assert from "node:assert/strict";
import test from "node:test";

import { memoryCommandWords, readPlainWordsPlan } from "../src/routes/chat.js";
import {
  extractPersistentMemoryCommands,
  isOwnMemoryCommand,
} from "../src/services/memoryService.js";
import { readPlainIntent } from "../src/services/plainIntentService.js";

// RADKO 14.12.2026: „казвам му какво искам и да го почва“. On the live site
// the Gemini key and OpenAI both failed, so plain words ran nothing.

test("the plain-words reader asks Vertex Gemini first, with no API key at all", async () => {
  const calls = [];
  const intent = await readPlainIntent({
    message: "kakwi failowe imam w drive",
    apiKey: "",
    geminiApiKey: "",
    vertexReady: true,
    vertexRequest: async (options) => {
      calls.push(options);
      return { text: JSON.stringify({ action: "files.read", query: "" }) };
    },
  });
  assert.equal(intent.action, "files.read");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].input[0].content.includes("kakwi failowe imam w drive"));
});

test("when Vertex fails, the reader still tries the Gemini key", async () => {
  const order = [];
  const intent = await readPlainIntent({
    message: "imam li nowi pisma dnes",
    geminiApiKey: "gemini-key",
    apiKey: "",
    vertexReady: true,
    vertexRequest: async () => {
      order.push("vertex");
      throw new Error("VERTEX_GEMINI_RATE_LIMITED");
    },
    geminiRequest: async () => {
      order.push("gemini");
      return { text: JSON.stringify({ action: "mail.read", query: "днес" }) };
    },
  });
  assert.equal(intent.action, "mail.read");
  assert.deepEqual(order, ["vertex", "gemini"]);
});

test("with no reader at all nothing is asked", async () => {
  assert.equal(
    await readPlainIntent({ message: "imam li nowi pisma dnes", apiKey: "", geminiApiKey: "", vertexReady: false }),
    null,
  );
});

test("the chat asks the reader with only Vertex set up", async () => {
  let asked = 0;
  await readPlainWordsPlan({
    message: "kakvo imam utre v kalendara",
    apiKey: "",
    geminiApiKey: "",
    vertexReady: true,
    read: async () => {
      asked += 1;
      return null;
    },
  });
  assert.equal(asked, 1);
  asked = 0;
  await readPlainWordsPlan({
    message: "kakvo imam utre v kalendara",
    apiKey: "",
    geminiApiKey: "",
    vertexReady: false,
    read: async () => {
      asked += 1;
      return null;
    },
  });
  assert.equal(asked, 0);
});

test("„zapomni che …“ in Latin letters is his own memory command, the fact in his words", () => {
  const cases = [
    ["zapomni che obicham kafe", "Запомни, че obicham kafe", [{ fact: "obicham kafe", scope: "personal" }]],
    ["Zapomni: kucheto mi se kazwa Reks", "Запомни: kucheto mi se kazwa Reks", [{ fact: "kucheto mi se kazwa Reks", scope: "personal" }]],
    ["zapomni za proekta che firmata e SINHRON", "Запомни за проекта, че firmata e SINHRON", [{ fact: "firmata e SINHRON", scope: "project" }]],
    // RADKO 15.12.2026: a bare „zapomni …“ saves too, in his own words.
    ["zapomni lubimiq mi grad e Plovdiv", "Запомни lubimiq mi grad e Plovdiv", [{ fact: "lubimiq mi grad e Plovdiv", scope: "personal" }]],
  ];
  for (const [typed, read, facts] of cases) {
    assert.equal(memoryCommandWords(typed), read, typed);
    assert.deepEqual(extractPersistentMemoryCommands(memoryCommandWords(typed)), facts, typed);
    assert.equal(isOwnMemoryCommand(memoryCommandWords(typed)), true, typed);
  }
  // Other words stay as they are.
  for (const typed of ["zapomnih che", "zapomni li kakwo kazah", "запомни че обичам чай", "kak si"]) {
    assert.equal(memoryCommandWords(typed), typed, typed);
  }
});

test("the reader leaves the reason in the logs when a provider fails, without the person's words", async () => {
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(String(line));
  try {
    const intent = await readPlainIntent({
      message: "kakvo imam v kalendara utre",
      apiKey: "",
      geminiApiKey: "",
      vertexReady: true,
      vertexRequest: async () => {
        throw Object.assign(new Error("quota"), { code: "VERTEX_GEMINI_RATE_LIMITED" });
      },
    });
    assert.equal(intent, null);
  } finally {
    console.error = original;
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[PlainWords\] vertex failed: VERTEX_GEMINI_RATE_LIMITED \(\d+ ms\)$/u);
  assert.ok(!lines[0].includes("kalendara"));
});
