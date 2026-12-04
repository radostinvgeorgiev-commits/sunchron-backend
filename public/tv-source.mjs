const CREDENTIAL_PARAM = /^(?:api[_-]?key|key|token|access[_-]?token|auth|secret|pass(?:word)?|sig(?:nature)?)$/iu;

// Shared by the catalog importer and the isolated browser player.
export function tvSource(value) {
  try {
    const url = new URL(String(value));
    const host = url.hostname.toLowerCase().replace(/^www\./u, "");
    if (url.username || url.password || !["https:", "http:"].includes(url.protocol)) return null;
    for (const key of url.searchParams.keys()) if (CREDENTIAL_PARAM.test(key)) return null;
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
        /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(host) || host.includes(":")) return null;
    if (url.protocol !== "https:") return { url: url.href, kind: "unavailable" };
    if (["youtube.com", "youtube-nocookie.com", "youtu.be"].includes(host)) {
      const video = host === "youtu.be" ? url.pathname.slice(1) : url.searchParams.get("v") || url.pathname.match(/^\/embed\/([\w-]{11})$/u)?.[1];
      if (video && /^[\w-]{11}$/u.test(video)) return { url: url.href, kind: "youtube", video };
      const channel = url.pathname.match(/^\/channel\/(UC[\w-]+)(?:\/live)?\/?$/u)?.[1];
      if (channel) return { url: url.href, kind: "youtube", channel };
      return { url: url.href, kind: "unavailable" };
    }
    if (host === "twitch.tv" && /^\/[\w-]+\/?$/u.test(url.pathname)) return { url: url.href, kind: "twitch", channel: url.pathname.replaceAll("/", "") };
    if (["dailymotion.com", "dai.ly"].includes(host)) {
      const video = host === "dai.ly" ? url.pathname.slice(1) : url.pathname.match(/^\/video\/([\w]+)$/u)?.[1];
      if (video && /^\w+$/u.test(video)) return { url: url.href, kind: "dailymotion", video };
    }
    if (/\.m3u8(?:$|[/?])/iu.test(url.pathname) || /m3u8/iu.test(url.search)) return { url: url.href, kind: "hls" };
    if (/\.(?:mp4|webm|ogv)$/iu.test(url.pathname)) return { url: url.href, kind: "video" };
    return { url: url.href, kind: "unavailable" };
  } catch { return null; }
}
