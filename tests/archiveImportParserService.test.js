import { test } from "node:test";
import assert from "node:assert/strict";
import { parseExternalArchive } from "../src/services/archiveImportParserService.js";

test("парсва ChatGPT mapping дърво хронологично и спира при цикъл в parent", () => {
  const chatgpt = [
    {
      title: "Тест разговор",
      create_time: 1700000000,
      current_node: "n3",
      mapping: {
        n1: {
          parent: null,
          message: {
            author: { role: "user" },
            content: { parts: ["Здравей"] },
            create_time: 1,
          },
        },
        n2: {
          parent: "n1",
          message: {
            author: { role: "assistant" },
            content: { parts: ["Здравей!"] },
            create_time: 2,
          },
        },
        n3: {
          parent: "n2",
          message: {
            author: { role: "user" },
            content: { parts: ["предпочитам тъмна тема"] },
            create_time: 3,
          },
        },
      },
    },
    {
      title: "Цикъл",
      current_node: "c2",
      mapping: {
        c1: {
          parent: "c2",
          message: { author: { role: "user" }, content: { parts: ["Първо"] } },
        },
        c2: {
          parent: "c1",
          message: { author: { role: "assistant" }, content: { parts: ["Второ"] } },
        },
      },
    },
  ];

  const result = parseExternalArchive(chatgpt);
  assert.equal(result.format, "chatgpt");
  assert.equal(result.conversationCount, 2);
  assert.equal(result.messageCount, 5);
  assert.equal(result.conversations[0].messages[0].text, "Здравей");
  assert.equal(result.conversations[0].messages[2].text, "предпочитам тъмна тема");
  assert.ok(result.memoryCandidates.some((c) => c.text.includes("предпочитам")));
});

test("парсва Gemini / Takeout JSON", () => {
  const gemini = [
    {
      title: "Gemini chat",
      time: "2026-01-01T00:00:00Z",
      prompt: "целта ми е да науча Node.js",
      response: "Добре, ще ти помогна.",
    },
    {
      header: "Друг",
      messages: [
        { role: "user", text: "working on a project" },
        { role: "model", text: "Great!" },
      ],
    },
  ];

  const result = parseExternalArchive(gemini);
  assert.equal(result.format, "gemini");
  assert.equal(result.conversationCount, 2);
  assert.equal(result.messageCount, 4);
  assert.equal(result.memoryCandidates.length, 2);
});

test("маскира API ключове, карти и IBAN", () => {
  const data = [
    {
      title: "Sensitive",
      current_node: "n1",
      mapping: {
        n1: {
          parent: null,
          message: {
            author: { role: "user" },
            content: {
              parts: [
                "Ключът ми е sk-abc123def456ghi789jkl012 и карта 4111 1111 1111 1111 IBAN BG80BNBG96611020345678",
              ],
            },
          },
        },
      },
    },
  ];

  const result = parseExternalArchive(data);
  const text = result.conversations[0].messages[0].text;
  assert.ok(text.includes("[REDACTED]"));
  assert.ok(!text.includes("sk-"));
  assert.ok(!text.includes("4111"));
  assert.ok(!text.includes("BG80BNBG"));
  assert.ok(result.redactedCount >= 3);
});

test("дедупликира кандидати за памет", () => {
  const data = [
    {
      title: "Dup",
      current_node: "n2",
      mapping: {
        n1: {
          parent: null,
          message: { author: { role: "user" }, content: { parts: ["предпочитам кафе"] } },
        },
        n2: {
          parent: "n1",
          message: { author: { role: "user" }, content: { parts: ["Предпочитам   кафе"] } },
        },
      },
    },
  ];

  const result = parseExternalArchive(data);
  const mem = result.memoryCandidates.filter((c) =>
    c.text.toLowerCase().includes("кафе"),
  );
  assert.equal(mem.length, 1);
});

test("отказва невалиден JSON и неподдържан формат", () => {
  assert.throws(() => parseExternalArchive("not json"), /Invalid JSON/);
  assert.throws(() => parseExternalArchive({ foo: "bar" }), /Unsupported format/);
  assert.throws(() => parseExternalArchive([]), /Unsupported format/);
});
