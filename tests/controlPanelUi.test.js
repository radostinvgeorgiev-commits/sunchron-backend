import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function readPublic(name) {
  return readFileSync(resolve("public", name), "utf8");
}

test("control panel page renders connector controls and API console", () => {
  const html = readPublic("panel.html");
  assert.match(html, /NovariumAI · Control Panel/u);
  assert.match(html, /id="googleConnectBtn"/u);
  assert.match(html, /id="githubConnectBtn"/u);
  assert.match(html, /id="requestForm"/u);
  // The panel has its own look and script, so the site's stay as they are.
  assert.match(html, /href="\/panel\.css"/u);
  assert.match(html, /src="\/panel\.js"/u);
});

test("control panel script defines backend endpoint buttons", () => {
  const app = readPublic("panel.js");
  assert.match(app, /"Система и диагностика"/u);
  assert.match(app, /\/api\/google\/status/u);
  assert.match(app, /\/api\/github\/status/u);
  assert.match(app, /\/chat\/chat/u);
  assert.match(app, /\/api\/connections\/revoke/u);
});

test("the panel lives at /panel; the home page and Поверителност stay the site's", async () => {
  process.env.NODE_ENV = "test";
  const { default: request } = await import("supertest");
  const { default: app } = await import("../server.js");
  const panel = await request(app).get("/panel").set("Host", "novariumai.com").expect(200);
  assert.match(panel.text, /NovariumAI · Control Panel/u);
  const home = await request(app).get("/").set("Host", "novariumai.com").expect(200);
  assert.doesNotMatch(home.text, /Control Panel/u);
  // Google's reviewers read the whole privacy policy, not a short stand-in.
  const privacy = await request(app).get("/privacy").set("Host", "novariumai.com").expect(200);
  assert.ok(privacy.text.length > 20_000, String(privacy.text.length));
  assert.doesNotMatch(privacy.text, /За пълна правна версия допълни/u);
});
