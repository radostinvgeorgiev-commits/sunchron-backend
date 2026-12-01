import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { tvSource } from "../public/tv-source.mjs";

const code = readFileSync(new URL("../public/tv-player.mjs", import.meta.url), "utf8")
  .replace(/^import .*;\n/gmu, "");
function player(t, urls) {
  const { window } = new JSDOM('<video id="video"></video><div id="embed"></div><p id="status"></p><button id="retry"></button>', {
    url: `https://novariumai.com/tv-player.html#sources=${encodeURIComponent(JSON.stringify(urls))}`,
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const instances = [];
  window.tvSource = tvSource;
  window.Hls = class {
    static Events = { MANIFEST_PARSED: "manifest", ERROR: "error" };
    static isSupported() { return true; }
    constructor() { this.events = {}; instances.push(this); }
    on(name, callback) { this.events[name] = callback; }
    loadSource(url) { this.url = url; }
    attachMedia(video) { this.video = video; }
    destroy() { this.destroyed = true; }
  };
  window.HTMLMediaElement.prototype.pause = () => {};
  window.HTMLMediaElement.prototype.load = () => {};
  window.HTMLMediaElement.prototype.canPlayType = () => "";
  window.HTMLMediaElement.prototype.play = function () { this.dispatchEvent(new window.Event("playing")); return Promise.resolve(); };
  window.eval(code);
  return { window, instances, status: window.document.getElementById("status") };
}
test("HLS player destroys failed streams, tries the next source and ignores stale callbacks", (t) => {
  const { window, instances, status } = player(t, ["https://tv.example/one.m3u8", "https://tv.example/two.m3u8"]);
  assert.equal(instances[0].url, "https://tv.example/one.m3u8");
  instances[0].events.error(null, { fatal: true });
  assert.equal(instances[0].destroyed, true);
  assert.equal(instances[1].url, "https://tv.example/two.m3u8");
  instances[0].events.error(null, { fatal: true });
  assert.equal(instances.length, 2);
  instances[1].events.manifest();
  assert.equal(status.textContent, "");
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(instances[1].destroyed, true);
  assert.equal(window.document.getElementById("video").hasAttribute("src"), false);
});
test("invalid and insecure sources show an in-player error and never navigate", (t) => {
  const { window, instances, status } = player(t, ["javascript:alert(1)", "http://tv.example/insecure.m3u8"]);
  assert.equal(instances.length, 0);
  assert.match(status.textContent, /няма съвместим защитен поток/u);
  assert.equal(window.document.querySelector("iframe"), null);
  assert.equal(window.location.pathname, "/tv-player.html");
});
test("embedded channels use a trusted nested player without leaving the website", (t) => {
  const { window, instances } = player(t, ["https://www.youtube.com/channel/UCU1i6qBMjY9El6q5L2OK8hA/live"]);
  assert.equal(instances.length, 0);
  const frame = window.document.querySelector("iframe");
  assert.equal(new URL(frame.src).origin, "https://www.youtube-nocookie.com");
  assert.equal(new URL(frame.src).searchParams.get("channel"), "UCU1i6qBMjY9El6q5L2OK8hA");
  assert.equal(window.location.origin, "https://novariumai.com");
});
