import { tvSource } from "./tv-source.mjs";
import Hls from "./vendor/hls-1.7.4/hls.min.mjs";

const video = document.getElementById("video");
const embed = document.getElementById("embed");
const status = document.getElementById("status");
const retry = document.getElementById("retry");
const screen = document.getElementById("screen");
const pictureControls = document.getElementById("picture-controls");
const resolution = document.getElementById("resolution");
const sound = document.getElementById("sound");
let sources = [];
try {
  const input = JSON.parse(new URLSearchParams(location.hash.slice(1)).get("sources") || "[]");
  if (Array.isArray(input)) sources = input.slice(0, 16).map(tvSource).filter((s) => s && s.kind !== "unavailable");
} catch { /* Invalid input stays inside the player as an explicit error. */ }
let hls;
let timer;
let attempt = 0;
let generation = 0;
let lastFailure = "unavailable";
const messages = {
  connecting: "Свързване с канала…",
  playing: "",
  blocked: "Натисни Play, за да започне излъчването.",
  unavailable: "Каналът не е достъпен в момента или е ограничен за този регион. Избери друг канал или опитай отново.",
  unsupported: "За този канал в каталога няма съвместим защитен поток. Избери друг канал.",
  embedded: "Ако излъчването не започне, натисни Play в плеъра.",
  denied: "Източникът отказва достъп до канала. Възможно е ограничение за региона или изискване за права.",
  missing: "Адресът на излъчването вече не е наличен при източника.",
  network: "Излъчването не може да се получи от източника. Възможна е мрежова грешка или забранено вграждане.",
  codec: "Браузърът не поддържа формата на този поток. Опитай друг наличен източник или канал.",
};
function report(state) {
  screen.dataset.state = state;
  status.textContent = messages[state] || "";
  retry.hidden = !["unavailable", "unsupported", "denied", "missing", "network", "codec"].includes(state);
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
  video.onerror = null;
  pictureControls.hidden = true;
  delete screen.dataset.availableHeights;
  delete screen.dataset.qualityMode;
  resolution.textContent = "";
  embed.replaceChildren();
  embed.hidden = true;
}
function play() {
  stop();
  const source = sources[attempt];
  if (!source) { report(sources.length ? lastFailure : "unsupported"); return; }
  const current = generation;
  const failed = (reason = "unavailable") => {
    if (generation !== current) return;
    lastFailure = reason;
    attempt += 1;
    play();
  };
  delete screen.dataset.errorDetail;
  delete screen.dataset.httpStatus;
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
  pictureControls.hidden = false;
  video.onerror = () => failed(video.error?.code === 4 ? "codec" : "unavailable");
  const start = () => {
    if (generation !== current) return;
    video.play().catch((error) => {
      if (generation !== current) return;
      if (error.name === "NotAllowedError") {
        // A slow manifest may outlive the channel click's autoplay permission.
        // Continue muted and offer a direct sound button inside this player.
        video.muted = true;
        sound.hidden = false;
        video.play().catch(() => { if (generation === current) { clearTimeout(timer); report("blocked"); } });
      }
      else if (error.name !== "AbortError") failed();
    });
  };
  timer = setTimeout(() => failed(), 25_000);
  if (source.kind === "hls" && Hls.isSupported()) {
    hls = new Hls({ enableWorker: false, emeEnabled: false, autoStartLoad: false, maxBufferLength: 15, maxMaxBufferLength: 30 });
    const engine = hls;
    let recovered = false;
    engine.on(Hls.Events.MANIFEST_PARSED, () => {
      if (generation !== current) return;
      const levels = engine.levels;
      const choices = levels.map((level, index) => ({ level, index })).filter(({ level }) => level.height > 0);
      // Start with a real HD variant when offered; automatic adaptation remains
      // available for slower connections. Hls.js already filters codecs and
      // audio-only variants before MANIFEST_PARSED.
      const hd = choices.filter(({ level }) => level.height >= 720 && level.height <= 1080);
      if (hd.length) engine.startLevel = hd[0].index;
      screen.dataset.availableHeights = [...new Set(choices.map(({ level }) => level.height))].join(",");
      screen.dataset.qualityMode = "auto";
      engine.startLoad();
      start();
    });
    engine.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      if (generation !== current) return;
      const level = engine.levels[data.level];
      screen.dataset.videoCodec = level?.videoCodec || "";
      screen.dataset.audioCodec = level?.audioCodec || "";
    });
    engine.on(Hls.Events.ERROR, (_event, data) => {
      if (generation !== current) return;
      screen.dataset.errorDetail = data.details || data.type || "unknown";
      const code = data.response?.code || data.networkDetails?.status || 0;
      screen.dataset.httpStatus = String(code);
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered && data.details !== "manifestIncompatibleCodecsError") {
        recovered = true;
        engine.recoverMediaError();
        return;
      }
      failed(data.details === "manifestIncompatibleCodecsError" ? "codec" : code === 401 || code === 403 ? "denied" : code === 404 || code === 410 ? "missing" : data.type === Hls.ErrorTypes.NETWORK_ERROR ? "network" : "unavailable");
    });
    hls.loadSource(source.url);
    hls.attachMedia(video);
  } else if (source.kind === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
    failed("codec");
  } else {
    video.src = source.url;
    start();
  }
}
video.addEventListener("playing", () => { clearTimeout(timer); report("playing"); });
video.addEventListener("waiting", () => report("connecting"));
const showResolution = () => {
  const height = video.videoHeight;
  resolution.textContent = height ? `${height}p${height >= 720 ? " HD" : ""}` : "";
  screen.dataset.height = String(height);
};
video.addEventListener("loadedmetadata", showResolution);
video.addEventListener("resize", showResolution);
video.addEventListener("volumechange", () => { sound.hidden = !video.muted; });
sound.addEventListener("click", () => { video.muted = false; video.play().catch(() => report("blocked")); });
retry.addEventListener("click", () => { attempt = 0; lastFailure = "unavailable"; play(); });
window.addEventListener("pagehide", stop);
play();
