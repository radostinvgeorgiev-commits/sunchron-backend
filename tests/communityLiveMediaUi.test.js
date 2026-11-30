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
  assert.equal(find(".media-live a"), null);
  assert.equal(new URL(frame.src).searchParams.get("autoplay"), "1");
  find('[data-tab="feed"]').click();
  assert.equal(player.children.length, 0);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert(find(".media-live-now").hidden);
});

test("Every TV card opens an in-page player without changing the page", (t) => {
  const { window, find } = openMedia(t);
  const url = window.location.href;
  const buttons = [...window.document.querySelectorAll(".media-live-station")];
  assert(buttons.length >= 8);
  const ids = new Set();
  for (const button of buttons) {
    button.click();
    const players = window.document.querySelectorAll(".media-live-player iframe");
    assert.equal(players.length, 1);
    assert.equal(players[0].title, button.textContent);
    const embed = new URL(players[0].src);
    assert.equal(embed.origin, "https://www.youtube-nocookie.com");
    assert.match(embed.pathname, /^\/embed\/[\w-]{11}$/u);
    ids.add(embed.pathname);
    assert.equal(window.location.href, url);
    assert.equal(find(".media-live a"), null);
  }
  assert.equal(ids.size, buttons.length);
});

test("Radio uses direct allowlisted audio and stops on category change or close", (t) => {
  const { window, find } = openMedia(t);
  const player = find(".media-live-player");
  const policy = [...server.matchAll(/"media-src ([^"]+)"/g)].map((match) => match[1]);
  assert.equal(policy.length, 1);
  find('[data-live-kind="radio"]').click();
  for (const button of window.document.querySelectorAll(".media-live-station")) {
    button.click();
    assert.equal(player.children.length, 1);
    const audio = player.querySelector("audio");
    if (audio) {
      assert.equal(audio.controls, true);
      const source = new URL(audio.src);
      assert.equal(source.protocol, "https:");
      const allowed = policy[0].split(" ").some((entry) =>
        entry === source.origin || (entry.startsWith("https://*.") && source.hostname.endsWith(entry.slice("https://*".length))),
      );
      assert(allowed, `неразрешен аудио източник: ${source.origin}`);
      assert.match(find(".media-live-status").textContent, /свири/);
    } else {
      const frame = player.querySelector("iframe");
      assert.equal(new URL(frame.src).origin, "https://www.youtube-nocookie.com");
      assert.match(find(".media-live-status").textContent, /звукът/);
    }
    assert.equal(find(".media-live a"), null);
  }
  [...window.document.querySelectorAll(".media-live-station")]
    .find((button) => button.textContent === "KEXP").click();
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
  assert.equal(find(".media-live a"), null);
});

test("Bulgaria 24 opens the broadcaster's YouTube simulcast within Media", (t) => {
  const { window, find } = openMedia(t);
  const channel = [...window.document.querySelectorAll(".media-live-station")]
    .find((button) => button.textContent === "България 24");
  assert(channel);
  channel.click();
  assert.equal(new URL(find(".media-live-player iframe").src).pathname, "/embed/6qUjB5R8Dx8");
  assert.equal(find(".media-live a"), null);
});
