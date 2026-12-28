import assert from "node:assert/strict";
import express from "express";
import { createDirectMessageRouter } from "../../src/routes/directMessageRouter.js";
import { DirectMessageService, directMessageHandleForOwner, userHandleFor } from "../../src/services/directMessageService.js";
import { createLocalDocumentStore } from "../../src/services/localDocumentStore.js";

export async function communityCalls(browser, origin) {
  const store = createLocalDocumentStore();
  const service = new DirectMessageService({ store });
  const alice = { email: "alice@robot.test", displayName: "Alice" };
  const bob = { email: "bob@robot.test", displayName: "Bob" };
  await service.listPeople(alice);
  await service.listPeople(bob);
  const translationRequests = [];
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.owner = req.get("x-robot-caller") === "alice" ? alice : bob;
    next();
  });
  app.use("/api/dm", createDirectMessageRouter({
    service,
    rtcStore: store,
    env: { GEMINI_API_KEY: "local-robot" },
    fetchImpl: async (_url, { body }) => {
      const prompt = JSON.parse(body).contents[0].parts[0].text;
      translationRequests.push(prompt);
      return Response.json({ candidates: [{ content: { parts: [{ text: "Guten Tag, Bob." }] } }] });
    },
  }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const api = `http://127.0.0.1:${server.address().port}`;
  const pages = [];
  const errors = [];
  const openPeer = async (id, peer, lang, width) => {
    const page = await browser.newPage({ viewport: { width, height: 740 }, permissions: ["camera", "microphone"] });
    pages.push(page);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) {
        window[name] = class {
          start() { window.robotSpeech = this; }
          abort() { this.onend?.(); }
          dictate(transcript) { this.onresult?.({ resultIndex: 0, results: [[{ transcript }]] }); }
        };
      }
    });
    // The real authentication response now binds global DM alerts to the
    // verified shell identity. Match that identity to this synthetic router,
    // not the unrelated generic robot profile.
    await page.route("**/api/auth/session", async (route) => {
      const response = await route.fetch();
      const session = await response.json();
      const identity = id === "alice" ? alice : bob;
      await route.fulfill({ json: { ...session, user: { ...session.user, dmHandle: directMessageHandleForOwner(identity) } } });
    });
    await page.route("**/api/dm**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const body = request.postData();
      const response = await fetch(api + url.pathname + url.search, {
        method: request.method(),
        headers: { "x-robot-caller": id, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body || undefined,
      });
      await route.fulfill({ status: response.status, json: await response.json() });
    });
    await page.goto(origin + `/?lang=${lang}`, { waitUntil: "domcontentloaded" });
    await page.locator("#chatInput").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#chatInput").fill("Отвори чата с хора");
    await page.locator("#sendBtn").click();
    await page.locator(".dm-people").getByRole("button", { name: peer }).click({ timeout: 8000 });
    return page;
  };

  try {
    const caller = await openPeer("alice", "Bob", "en", 320);
    const callee = await openPeer("bob", "Alice", "de", 390);
    await caller.locator(".dm-voice-call-btn").click();
    await callee.locator(".dm-decline-call").click({ timeout: 15000 });
    await caller.getByText("Call declined.", { exact: true }).waitFor({ timeout: 10000 });
    await caller.locator(".dm-call-close-btn").click();

    await caller.locator(".dm-voice-call-btn").click();
    await callee.locator(".dm-accept-call").click({ timeout: 15000 });
    await caller.locator(".dm-call-mic-btn:enabled").waitFor({ timeout: 20000 });
    const audioTracks = await caller.locator(".dm-remote-video").evaluate((video) => ({
      audio: video.srcObject?.getAudioTracks().length,
      video: video.srcObject?.getVideoTracks().length,
    }));
    assert.deepEqual(audioTracks, { audio: 1, video: 0 });
    await callee.locator(".dm-call-close-btn").click();
    await caller.getByText("The call has ended.", { exact: true }).waitFor({ timeout: 10000 });
    await caller.locator(".dm-call-close-btn").click();

    await caller.locator(".dm-video-call-btn").click();
    await callee.locator(".dm-accept-call").click({ timeout: 15000 });
    for (const page of [caller, callee]) {
      await page.waitForFunction(() => {
        const stream = document.querySelector(".dm-remote-video")?.srcObject;
        return stream?.getAudioTracks().length && stream?.getVideoTracks().length;
      }, null, { timeout: 20000 });
    }

    await caller.locator(".dm-call-mic-btn").click({ timeout: 10000 });
    assert.equal(await caller.evaluate(() => window.robotSpeech.lang), "en");
    await caller.evaluate(() => window.robotSpeech.dictate("Hello, Bob."));
    await callee.locator(".dm-call-captions").getByText("Alice: Guten Tag, Bob.").waitFor({ timeout: 10000 });
    assert.ok(translationRequests.some((prompt) => prompt.includes('language code "de"')));
    await caller.locator(".dm-call-mute-btn").click();
    assert.equal(await caller.locator(".dm-call-mute-btn").getAttribute("aria-pressed"), "true");
    assert.equal(await caller.locator(".dm-call-mic-btn").getAttribute("aria-pressed"), "false");
    await caller.locator(".dm-call-close-btn").click();
    await callee.locator(".dm-local-video").waitFor({ state: "hidden", timeout: 10000 });
    assert.equal(await callee.locator(".dm-remote-video").evaluate((video) => video.srcObject), null);
    const history = await service.listMessages(bob, userHandleFor(alice.email));
    assert.ok(history.some((message) => message.body === "Hello, Bob."));
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all(pages.map((page) => page.close()));
    server.close();
  }
}
