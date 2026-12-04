import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const community = readFileSync(new URL("../public/community.js", import.meta.url), "utf8");
const television = readFileSync(new URL("../public/live-tv.js", import.meta.url), "utf8");
const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const channels = [
  { id: "bnt1", name: "БНТ 1", groups: ["Bulgaria"], streams: [{ url: "https://tv.example/bnt1.m3u8", kind: "hls" }] },
  { id: "world", name: "World <img src=x onerror=alert(1)>", groups: ["France"], streams: [{ url: "https://tv.example/world.m3u8", kind: "hls" }] },
  ...Array.from({ length: 70 }, (_, i) => ({ id: `c${i}`, name: `Channel ${i}`, groups: ["United States"], streams: [] })),
];
async function openMedia(t, catalogFetch) {
  const { window } = new JSDOM('<main id="appShell"><div class="chat-toolbar"></div></main>', { runScripts: "outside-only", url: "https://novariumai.com/" });
  t.after(() => window.close());
  window.AbortSignal = AbortSignal;
  window.fetch = async (url) => url.startsWith("/data/")
    ? (catalogFetch ? catalogFetch() : { ok: true, json: async () => ({ channels }) })
    : { ok: true, json: async () => ({ videos: [], posts: [], threads: [], people: [] }) };
  window.HTMLMediaElement.prototype.play = function () { this.dispatchEvent(new window.Event("playing")); return Promise.resolve(); };
  window.HTMLMediaElement.prototype.pause = () => {};
  window.HTMLMediaElement.prototype.load = () => {};
  window.eval(television);
  window.eval(community);
  window.document.dispatchEvent(new window.Event("novarium:community"));
  const find = (selector) => window.document.querySelector(selector);
  find('[data-tab="media"]').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { window, find };
}
test("TV selects an isolated in-site player, keeps the URL, and stops on leaving Media", async (t) => {
  const { window, find } = await openMedia(t);
  assert.equal(find(".tv-player-frame"), null);
  assert.equal(window.document.querySelectorAll(".tv-channel").length, 60);
  find(".tv-channel").click();
  const frame = find(".tv-player-frame");
  const url = new URL(frame.src);
  assert.equal(url.origin, "https://novariumai.com");
  assert.equal(url.pathname, "/tv-player.html");
  assert.deepEqual(JSON.parse(new URLSearchParams(url.hash.slice(1)).get("sources")), ["https://tv.example/bnt1.m3u8"]);
  assert.doesNotMatch(frame.getAttribute("sandbox"), /allow-top-navigation|allow-popups/u);
  assert.equal(find(".media-live a"), null);
  assert.equal(window.location.href, "https://novariumai.com/");
  find('[data-tab="feed"]').click();
  assert.equal(find(".tv-player-frame"), null);
});
test("TV country filter, search, pagination, empty state and untrusted names", async (t) => {
  const { window, find } = await openMedia(t);
  find(".tv-more").click();
  assert.equal(window.document.querySelectorAll(".tv-channel").length, 72);
  assert.equal(find(".tv-channel img"), null);
  find(".tv-bulgaria").click();
  assert.equal(window.document.querySelectorAll(".tv-channel").length, 1);
  assert.match(find(".tv-channel").textContent, /БНТ 1/u);
  find(".tv-search").value = "липсва";
  find(".tv-search").dispatchEvent(new window.Event("input"));
  assert.match(find(".tv-empty").textContent, /Няма канали/u);
  find(".tv-search").value = "";
  find(".tv-search").dispatchEvent(new window.Event("input"));
  find(".tv-channel").click();
  find(".tv-stop").click();
  assert.equal(find(".tv-player-frame"), null);
});
test("failed catalog load can be retried without losing filters", async (t) => {
  let attempts = 0;
  const { find } = await openMedia(t, async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("offline");
    return { ok: true, json: async () => ({ channels }) };
  });
  assert.equal(find(".tv-reload").hidden, false);
  find(".tv-search").value = "БНТ";
  find(".tv-reload").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(attempts, 2);
  assert.match(find(".tv-channel").textContent, /БНТ/u);
});
test("TV explains provider-only and insecure HTTP entries without opening external pages", async (t) => {
  const { window, find } = await openMedia(t, async () => ({ ok: true, json: async () => ({ channels: [
    { id: "provider", name: "Provider TV", groups: ["Bulgaria"], access: "provider", streams: [] },
    { id: "http", name: "HTTP TV", groups: ["Bulgaria"], streams: [{ url: "http://tv.example/main.m3u8", kind: "unavailable" }] },
  ] }) }));
  window.document.querySelectorAll(".tv-channel")[0].click();
  assert.match(find(".tv-playback-status").textContent, /достъп от доставчика/u);
  assert.equal(find(".tv-player-frame"), null);
  window.document.querySelectorAll(".tv-channel")[1].click();
  assert.match(find(".tv-playback-status").textContent, /HTTP адрес/u);
  assert.equal(find(".tv-player-frame"), null);
  assert.equal(window.location.href, "https://novariumai.com/");
});
test("radio keeps direct allowlisted audio; switching categories stops TV and audio", async (t) => {
  const { window, find } = await openMedia(t);
  find(".tv-channel").click();
  find('[data-live-kind="radio"]').click();
  assert.equal(find(".tv-player-frame"), null);
  assert.equal(find(".media-tv-catalog").hidden, true);
  const policy = [...server.matchAll(/"media-src ([^"]+)"/g)].map((m) => m[1]).find((p) => p.includes("play.global.audio"));
  for (const button of window.document.querySelectorAll(".media-live-station")) {
    button.click();
    const audio = find(".media-live-player audio");
    if (audio) {
      assert.equal(audio.controls, true);
      const source = new URL(audio.src);
      assert(policy.split(" ").some((entry) => entry === source.origin || (entry.startsWith("https://*.") && source.hostname.endsWith(entry.slice(9)))));
    }
  }
  find('[data-live-kind="tv"]').click();
  assert.equal(find(".media-live-player").children.length, 0);
  assert.equal(find(".media-tv-catalog").hidden, false);
  find(".tv-channel").click();
  find(".share-close").click();
  assert.equal(find(".tv-player-frame"), null);
});
test("a video upload the server takes shows the done line and the new list, and empties the picker", async (t) => {
  const { window, find } = await openMedia(t);
  const pageFetch = window.fetch;
  const sent = [];
  const mediaUrl = "https://storage.googleapis.com/novariumai-media-eu/videos/1764460000000-a1b2c3d4e5f6.mp4";
  window.fetch = async (url, options) => {
    if (url !== "/api/media/upload") return pageFetch(url, options);
    sent.push(options);
    return {
      ok: true,
      status: 201,
      json: async () => ({
        mediaUrl,
        videos: [{ id: "v1", kind: "upload", mediaUrl, title: "Моят клип", channelId: "me", channelName: "Аз", createdAt: "2026-12-04T00:00:00.000Z", likesCount: 0 }],
      }),
    };
  };
  window.prompt = () => "Моят клип";
  const input = find(".media-upload-input");
  let cleared = false;
  Object.defineProperty(input, "files", { configurable: true, get: () => (cleared ? [] : [new window.File(["video"], "clip.mp4", { type: "video/mp4" })]) });
  Object.defineProperty(input, "value", { configurable: true, get: () => (cleared ? "" : "C:\\fakepath\\clip.mp4"), set: (next) => { if (next === "") cleared = true; } });
  input.dispatchEvent(new window.Event("change"));
  for (let tick = 0; tick < 20 && !/качено|грешка|Cannot/iu.test(find(".media-status").textContent); tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].headers["X-Video-Title"], encodeURIComponent("Моят клип"));
  assert.match(find(".media-status").textContent, /Видеото е качено/u);
  assert.equal(find(".media-list video")?.getAttribute("src"), mediaUrl);
  assert.equal(cleared, true);
});
test("a refused video upload shows the server's words and empties the picker for another try", async (t) => {
  const { window, find } = await openMedia(t);
  const pageFetch = window.fetch;
  window.fetch = async (url, options) => {
    if (url !== "/api/media/upload") return pageFetch(url, options);
    return { ok: false, status: 409, json: async () => ({ error: "„Медия“ е пълна: 200 записа на всички хора заедно. Ще можеш да публикуваш, когато някой махне свой запис." }) };
  };
  window.prompt = () => "Моят клип";
  const input = find(".media-upload-input");
  let cleared = false;
  Object.defineProperty(input, "files", { configurable: true, get: () => (cleared ? [] : [new window.File(["video"], "clip.mp4", { type: "video/mp4" })]) });
  Object.defineProperty(input, "value", { configurable: true, get: () => (cleared ? "" : "C:\\fakepath\\clip.mp4"), set: (next) => { if (next === "") cleared = true; } });
  input.dispatchEvent(new window.Event("change"));
  for (let tick = 0; tick < 20 && !/пълна|Cannot/iu.test(find(".media-status").textContent); tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.match(find(".media-status").textContent, /„Медия“ е пълна/u);
  assert.equal(cleared, true);
});
