import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const community = readFileSync(new URL("../public/community.js", import.meta.url), "utf8");
const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");

function openMedia(t) {
  const { window } = new JSDOM('<main id="appShell"><div class="chat-toolbar"></div></main>', {
    runScripts: "outside-only",
    url: "https://novariumai.com/",
  });
  t.after(() => window.close());
  window.fetch = async () => ({ ok: true, json: async () => ({ videos: [], posts: [], threads: [], people: [] }) });
  window.HTMLMediaElement.prototype.play = function () {
    this.dispatchEvent(new window.Event("playing"));
    return Promise.resolve();
  };
  window.HTMLMediaElement.prototype.pause = () => {};
  window.HTMLMediaElement.prototype.load = () => {};
  window.eval(community);
  window.document.dispatchEvent(new window.Event("novarium:community"));
  const find = (selector) => window.document.querySelector(selector);
  find('[data-tab="media"]').click();
  return { window, find };
}

test("TV mounts one official embed on demand and stops when leaving Media", (t) => {
  const { find } = openMedia(t);
  const player = find(".media-live-player");
  const button = find(".media-live-station");
  assert.equal(player.children.length, 0);
  button.click();
  const frame = player.querySelector("iframe");
  assert.equal(new URL(frame.src).origin, "https://www.youtube-nocookie.com");
  assert.equal(frame.title, button.textContent);
  assert.equal(frame.referrerPolicy, "strict-origin-when-cross-origin");
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(new URL(find(".media-live-source").href).hostname, "www.france24.com");
  find('[data-tab="feed"]').click();
  assert.equal(player.children.length, 0);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert(find(".media-live-now").hidden);
});

test("Radio uses direct allowlisted audio and stops on category change or close", (t) => {
  const { window, find } = openMedia(t);
  const player = find(".media-live-player");
  const policy = [...server.matchAll(/"media-src ([^"]+)"/g)].map((match) => match[1]);
  assert.equal(policy.length, 1);
  find('[data-live-kind="radio"]').click();
  for (const button of window.document.querySelectorAll(".media-live-station")) {
    button.click();
    const audio = player.querySelector("audio");
    assert.equal(player.children.length, 1);
    assert.equal(audio.controls, true);
    assert(policy[0].split(" ").includes(new URL(audio.src).origin));
    assert.match(find(".media-live-status").textContent, /свири/);
  }
  player.querySelector("audio").dispatchEvent(new window.Event("error"));
  assert.match(find(".media-live-status").textContent, /не тръгна/);
  find('[data-live-kind="tv"]').click();
  assert.equal(player.children.length, 0);
  find(".media-live-station").click();
  find(".share-close").click();
  assert.equal(player.children.length, 0);
  assert(find(".community-dialog").hidden);
  assert(find(".media-upload-input"));
  assert(find(".media-form"));
  assert.equal(find(".media-live-links a").target, "_blank");
});
