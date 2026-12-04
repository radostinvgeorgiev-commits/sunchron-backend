import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function readPublic(name) {
  return readFileSync(resolve("public", name), "utf8");
}

test("control panel page renders connector controls and API console", () => {
  const html = readPublic("index.html");
  assert.match(html, /NovariumAI · Control Panel/u);
  assert.match(html, /id="googleConnectBtn"/u);
  assert.match(html, /id="githubConnectBtn"/u);
  assert.match(html, /id="requestForm"/u);
});

test("control panel script defines backend endpoint buttons", () => {
  const app = readPublic("app.js");
  assert.match(app, /"Система и диагностика"/u);
  assert.match(app, /\/api\/google\/status/u);
  assert.match(app, /\/api\/github\/status/u);
  assert.match(app, /\/chat\/chat/u);
  assert.match(app, /\/api\/connections\/revoke/u);
});
