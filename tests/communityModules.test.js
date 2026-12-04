import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml as escapeMsg, renderMessage, translateMessage } from "../public/modules/messages.js";
import { renderCaption } from "../public/modules/calls.js";
import { escapeHtml as escapeFeed, renderPost } from "../public/modules/feed.js";
import { escapeHtml as escapeCh, renderChannel } from "../public/modules/channels.js";

test("messages: escapeHtml защитава от XSS", () => {
  const raw = '<script>alert(1)</script>&"';
  const safe = escapeMsg(raw);
  assert.equal(safe.includes("<script>"), false);
  assert.equal(safe.includes("&lt;script&gt;"), true);
});

test("messages: renderMessage показва оригинал и превод", () => {
  const result = renderMessage(
    { body: "Hello" },
    { translated: "Здравей", sameLanguage: false },
  );
  assert.equal(result.hasTranslation, true);
  assert.equal(result.html.includes("Hello"), true);
  assert.equal(result.html.includes("Здравей"), true);
});

test("messages: translateMessage обработва грешка", async () => {
  const fakeFetch = async () => ({ ok: false });
  const result = await translateMessage("test", "bg", fakeFetch);
  assert.equal(result.unavailable, true);
  assert.equal(result.translated, "test");
});

test("calls: renderCaption екранира HTML", () => {
  const html = renderCaption("<img src=x onerror=alert(1)>");
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("&lt;img"), true);
});

test("feed: renderPost екранира полетата", () => {
  const rendered = renderPost({ id: "1", title: "<b>Hi</b>", body: "&", authorName: '"A"' });
  assert.equal(rendered.title.includes("<b>"), false);
  assert.equal(rendered.body.includes("&amp;"), true);
});

test("channels: renderChannel екранира", () => {
  const rendered = renderChannel({ id: "c1", title: "<script>", description: "ok" });
  assert.equal(rendered.title.includes("<script>"), false);
});

test("feed и channels експортират escapeHtml", () => {
  assert.equal(typeof escapeFeed, "function");
  assert.equal(typeof escapeCh, "function");
  assert.equal(escapeFeed("<"), "&lt;");
});
