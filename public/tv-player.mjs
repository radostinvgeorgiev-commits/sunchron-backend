import { tvSource } from "./tv-source.mjs";
import Hls from "./vendor/hls-1.7.4/hls.min.mjs";

const video = document.getElementById("video");
const embed = document.getElementById("embed");
const status = document.getElementById("status");
const retry = document.getElementById("retry");
let sources = [];
try {
  const input = JSON.parse(new URLSearchParams(location.hash.slice(1)).get("sources") || "[]");
  if (Array.isArray(input)) sources = input.slice(0, 16).map(tvSource).filter((s) => s && s.kind !== "unavailable");
} catch { /* Invalid input stays inside the player as an explicit error. */ }
let hls;
let timer;
let attempt = 0;
let generation = 0;
const messages = {
  connecting: "Свързване с канала…",
  playing: "",
  blocked: "Натисни Play, за да започне излъчването.",
  unavailable: "Каналът не е достъпен в момента или е ограничен за този регион. Избери друг канал или опитай отново.",
  unsupported: "За този канал в каталога няма съвместим защитен поток. Избери друг канал.",
  embedded: "Ако излъчването не започне, натисни Play в плеъра.",
};
function report(state) {
  status.textContent = messages[state] || "";
  retry.hidden = !["unavailable", "unsupported"].includes(state);
  if (parent !== window) parent.postMessage({ type: "novarium-tv-status", state }, location.origin);
}
function stop() {
  generation += 1;
  clearTimeout(timer);
  hls?.destroy();
  hls = undefined;
  video.pause();
  video.removeAttribute("src");
  video.load();
  video.hidden = true;
  embed.replaceChildren();
  embed.hidden = true;
}
function play() {
  stop();
  const source = sources[attempt];
  if (!source) { report(sources.length ? "unavailable" : "unsupported"); return; }
  const current = generation;
  const failed = () => {
    if (generation !== current) return;
    attempt += 1;
    play();
  };
  report("connecting");
  if (["youtube", "twitch", "dailymotion"].includes(source.kind)) {
    const frame = document.createElement("iframe");
    frame.title = "Телевизионно излъчване";
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    if (source.kind === "youtube") frame.src = source.video
      ? `https://www.youtube-nocookie.com/embed/${source.video}?autoplay=1&playsinline=1`
      : `https://www.youtube-nocookie.com/embed/live_stream?channel=${source.channel}&autoplay=1&playsinline=1`;
    else if (source.kind === "twitch") frame.src = `https://player.twitch.tv/?channel=${source.channel}&parent=${encodeURIComponent(location.hostname)}&autoplay=true`;
    else frame.src = `https://www.dailymotion.com/embed/video/${source.video}?autoplay=1`;
    frame.addEventListener("load", () => { if (generation === current) report("embedded"); });
    embed.append(frame);
    embed.hidden = false;
    return;
  }
  video.hidden = false;
  video.onerror = failed;
  const start = () => {
    if (generation !== current) return;
    video.play().catch((error) => {
      if (generation !== current) return;
      if (error.name === "NotAllowedError") { clearTimeout(timer); report("blocked"); }
      else if (error.name !== "AbortError") failed();
    });
  };
  timer = setTimeout(failed, 18_000);
  if (source.kind === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
    if (!Hls.isSupported()) { failed(); return; }
    hls = new Hls({ enableWorker: false, emeEnabled: false, maxBufferLength: 15, maxMaxBufferLength: 30 });
    hls.on(Hls.Events.MANIFEST_PARSED, start);
    hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) failed(); });
    hls.loadSource(source.url);
    hls.attachMedia(video);
  } else {
    video.src = source.url;
    start();
  }
}
video.addEventListener("playing", () => { clearTimeout(timer); report("playing"); });
video.addEventListener("waiting", () => report("connecting"));
retry.addEventListener("click", () => { attempt = 0; play(); });
window.addEventListener("pagehide", stop);
play();
