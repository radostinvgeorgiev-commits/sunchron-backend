// Focused actual composer + actual /chat handler, synthetic credentials/log
// records, no live AI or cloud operations. Run separately from the stub robot:
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node tests/ui/owner-read-framing.mjs
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
Object.assign(process.env, {
  NODE_ENV: "test", MEMORY_BACKEND: "local", PERSISTENCE_BACKEND: "local",
  GOOGLE_CLOUD_PROJECT: "fixture-project", K_SERVICE: "fixture-service",
  OPENAI_API_KEY: "fixture-only",
});
const { default: router } = await import("../../src/routes/chat.js");
const { getProductPlansService } = await import("../../src/services/productPlansService.js");
const { startStubServer } = await import("./stub-server.mjs");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const prompt = 'Не искам диагностика или статус. Прочети последните 3 записа от Cloud Build с инструмента read_runtime_logs (source=build). Върни само buildId, timestamp и severity за всеки. Ако този инструмент не ти е достъпен в чата, кажи „read_runtime_logs не е достъпен“.';
const fixture = await startStubServer();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const calls = [], submissions = [], billing = [];
const plans = getProductPlansService();
for (const name of ["reserve", "refund", "usage", "useFreeChat"]) plans[name] = async () => { billing.push(name); throw new Error("No billing"); };
globalThis.fetch = async (url, options = {}) => {
  const host = new URL(url).hostname;
  calls.push(host);
  if (host === "metadata.google.internal") return Response.json({ access_token: "fixture-token" });
  if (host === "logging.googleapis.com") {
    assert.equal(JSON.parse(options.body).pageSize, 3);
    return Response.json({ entries: [{ timestamp: "2026-12-27T13:00:00Z", severity: "ERROR", textPayload: "fixture-hidden-text", resource: { labels: { build_id: "fixture-build-id" } } }] });
  }
  throw new Error("Unexpected synthetic outbound " + host);
};
const handler = express().use(express.json(), (req, res, next) => {
  req.owner = { role: "owner", memoryOwnerId: "fixture-framed-ui-owner" };
  next();
}, router);
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 670 }, locale: "bg-BG", isMobile: true, hasTouch: true });
  await page.route("**/*", route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
  await page.route("**/chat/chat", async route => {
    const body = route.request().postDataJSON(); submissions.push(body);
    const response = await request(handler).post("/chat").set("Host", "cloudaicore.com").send(body);
    await route.fulfill({ status: response.status, headers: response.headers, body: response.text });
  });
  await page.goto(fixture.origin + "/?lang=bg");
  await page.waitForFunction(() => window.SynchronChat?.busy() === false);
  await page.locator("#councilModeBtn").click();
  await page.locator('input[name="councilProvider"][value="vertex-open"]').check();
  for (const [index, actual] of [prompt, `**${prompt}**`].entries()) {
    if (await page.locator("#councilModeBtn").getAttribute("aria-pressed") !== "true") await page.locator("#councilModeBtn").click();
    const before = calls.length;
    await page.locator("#chatInput").fill(actual);
    await page.locator("#sendBtn").click();
    await page.locator(".assistant-turn").last().getByText("fixture-build-id", { exact: false }).waitFor({ state: "visible" });
    await page.waitForFunction(() => window.SynchronChat?.busy() === false);
    assert.equal(submissions.length, index + 1);
    assert.equal(submissions[index].council, true);
    assert.ok(submissions[index].councilProviders.length >= 2);
    assert.equal(submissions[index].councilIntentId, undefined);
    assert.equal(submissions[index].message, actual);
    assert.deepEqual(calls.slice(before), ["metadata.google.internal", "logging.googleapis.com"]);
    assert.deepEqual(billing, []);
    const answer = page.locator(".assistant-turn").last();
    assert.match(await answer.innerText(), /0 единици/u);
    assert.match(await answer.innerText(), /fixture-build-id/u);
    assert.match(await answer.innerText(), /ERROR/u);
    assert.match(await answer.innerText(), /2026-12-27T13:00:00/u);
    assert.doesNotMatch(await answer.innerText(), /fixture-hidden-text/u);
    assert.equal(await page.locator(".council-card").count(), 0);
    assert.equal(await page.locator("#sendBtn").isEnabled(), true);
  }
  console.log("PASS actual composer Council submit, exact user text and outer bold → verified read SSE; one tool each, zero model/debit/cards; composer released.");
} finally {
  await browser.close();
  await new Promise(resolve => fixture.server.close(resolve));
}
