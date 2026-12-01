import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { tvSource } from "../public/tv-source.mjs";

const code = readFileSync(new URL("../public/tv-player.mjs", import.meta.url), "utf8")
  .replace(/^import .*;\n/gmu, "");
function player(t, urls, { levels = [], nativeType = "", mseSupported = true } = {}) {
  const { window } = new JSDOM('<main id="screen"><video id="video"></video><div id="embed"></div><p id="status"></p><button id="retry"></button><div id="picture-controls"><button id="sound"></button><span id="resolution"></span></div></main>', {
    url: `https://novariumai.com/tv-player.html#sources=${encodeURIComponent(JSON.stringify(urls))}`,
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const instances = [];
  window.tvSource = tvSource;
  window.Hls = class {
    static Events = { MANIFEST_PARSED: "manifest", ERROR: "error", LEVEL_SWITCHED: "level" };
    static ErrorTypes = { MEDIA_ERROR: "mediaError", NETWORK_ERROR: "networkError" };
    static isSupported() { return mseSupported; }
    constructor(config) { this.config = config; this.events = {}; this.levels = levels; instances.push(this); }
    on(name, callback) { this.events[name] = callback; }
    loadSource(url) { this.url = url; }
    attachMedia(video) { this.video = video; }
    startLoad() { this.started = true; }
    recoverMediaError() { this.recoveries = (this.recoveries || 0) + 1; }
    destroy() { this.destroyed = true; }
  };
  window.HTMLMediaElement.prototype.pause = () => {};
  window.HTMLMediaElement.prototype.load = () => {};
  window.HTMLMediaElement.prototype.canPlayType = () => nativeType;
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
test("TV prefers Hls.js over basic native HLS and starts in HD with automatic adaptation", (t) => {
  const levels = [{ height: 360 }, { height: 576 }, { height: 720, videoCodec: "avc1.64001f", audioCodec: "mp4a.40.2" }, { height: 1080 }];
  // Recent Chrome advertises native HLS too. It must not bypass our HLS engine
  // and its automatic quality selection merely because it returns "maybe".
  const { window, instances } = player(t, ["https://tv.example/main.m3u8"], { levels, nativeType: "maybe" });
  const engine = instances[0];
  assert.equal(engine.config.autoStartLoad, false);
  engine.events.manifest();
  assert.equal(engine.startLevel, 2);
  assert.equal(engine.started, true);
  assert.equal(window.document.getElementById("screen").dataset.availableHeights, "360,576,720,1080");
  assert.equal(window.document.getElementById("screen").dataset.qualityMode, "auto");
  assert.equal(engine.currentLevel, undefined, "manual level selection must remain unset");
  assert.equal(window.document.querySelector("select"), null);
  engine.events.level(null, { level: 2 });
  assert.equal(window.document.getElementById("screen").dataset.videoCodec, "avc1.64001f");
  const video = window.document.getElementById("video");
  Object.defineProperty(video, "videoHeight", { value: 720 });
  video.dispatchEvent(new window.Event("resize"));
  assert.equal(window.document.getElementById("resolution").textContent, "720p HD");
});
test("TV retains native HLS for devices without MediaSource support", (t) => {
  const { window, instances } = player(t, ["https://tv.example/main.m3u8"], { nativeType: "probably", mseSupported: false });
  assert.equal(instances.length, 0);
  assert.equal(window.document.getElementById("video").src, "https://tv.example/main.m3u8");
  assert.equal(window.document.querySelector("select"), null);
});
test("TV never invents HD for an SD source, and ignores quality events from a destroyed stream", (t) => {
  const { window, instances } = player(t, ["https://tv.example/a.m3u8", "https://tv.example/b.m3u8"], { levels: [{ height: 480 }] });
  instances[0].events.manifest();
  assert.equal(instances[0].startLevel, undefined);
  instances[0].events.error(null, { fatal: true });
  instances[0].events.manifest();
  assert.equal(window.document.getElementById("screen").dataset.availableHeights, undefined);
  instances[1].events.manifest();
  assert.equal(window.document.getElementById("screen").dataset.availableHeights, "480");
});
test("TV distinguishes denied, missing and incompatible-codec sources and bounds media recovery", (t) => {
  const { window, instances, status } = player(t, ["https://tv.example/main.m3u8"]);
  const engine = instances[0];
  engine.events.error(null, { fatal: true, type: "mediaError", details: "bufferAppendError" });
  assert.equal(engine.recoveries, 1);
  engine.events.error(null, { fatal: true, type: "mediaError", details: "manifestIncompatibleCodecsError" });
  assert.match(status.textContent, /Браузърът не поддържа/u);
  window.document.getElementById("retry").click();
  instances[1].events.error(null, { fatal: true, type: "networkError", details: "manifestLoadError", response: { code: 403 } });
  assert.match(status.textContent, /Източникът отказва/u);
  assert.equal(window.document.getElementById("screen").dataset.httpStatus, "403");
  window.document.getElementById("retry").click();
  instances[2].events.error(null, { fatal: true, type: "networkError", details: "manifestLoadError", response: { code: 404 } });
  assert.match(status.textContent, /вече не е наличен/u);
});
test("autoplay rejection continues muted and provides an in-player sound button", async (t) => {
  const { window, instances } = player(t, ["https://tv.example/main.m3u8"]);
  const video = window.document.getElementById("video");
  video.play = function () {
    if (!this.muted) return Promise.reject(Object.assign(new Error("autoplay"), { name: "NotAllowedError" }));
    this.dispatchEvent(new window.Event("playing"));
    return Promise.resolve();
  };
  instances[0].events.manifest();
  await Promise.resolve();
  assert.equal(video.muted, true);
  assert.equal(window.document.getElementById("sound").hidden, false);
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
