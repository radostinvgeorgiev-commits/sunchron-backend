import { tvSource } from "../../public/tv-source.mjs";

export const FREE_TV_PLAYLIST = "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8";

export function parseLiveTvCatalog(input, { now = () => new Date() } = {}) {
  if (!String(input).trimStart().startsWith("#EXTM3U")) throw new Error("INVALID_TV_PLAYLIST");
  const channels = new Map();
  let metadata = null;
  let entries = 0;
  for (const raw of String(input).split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      let quoted = false;
      let comma = -1;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '"') quoted = !quoted;
        if (line[i] === "," && !quoted) { comma = i; break; }
      }
      const attributes = Object.fromEntries([...line.slice(0, comma).matchAll(/([\w-]+)="([^"]*)"/gu)].map((m) => [m[1], m[2]]));
      metadata = comma < 0 ? null : {
        name: (attributes["tvg-name"] || line.slice(comma + 1)).trim().slice(0, 180),
        id: attributes["tvg-id"] || "",
        group: (attributes["group-title"] || "Other").trim().slice(0, 100),
        country: (attributes["tvg-country"] || "").toUpperCase(),
      };
      continue;
    }
    if (!line || line.startsWith("#") || !metadata) continue;
    const source = tvSource(line);
    if (metadata.name) {
      entries += 1;
      const id = (metadata.id || `${metadata.group}:${metadata.name}`).toLowerCase();
      const channel = channels.get(id) || { id, name: metadata.name, groups: [], countries: [], streams: [] };
      if (!channel.groups.includes(metadata.group)) channel.groups.push(metadata.group);
      if (/^[A-Z]{2}$/u.test(metadata.country) && !channel.countries.includes(metadata.country)) channel.countries.push(metadata.country);
      if (source && !channel.streams.some((s) => s.url === source.url)) channel.streams.push(source);
      channels.set(id, channel);
    }
    metadata = null;
  }
  const list = [...channels.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const channel of list) channel.streams.sort((a, b) => Number(a.kind === "unavailable") - Number(b.kind === "unavailable"));
  return {
    version: 1,
    updatedAt: now().toISOString(),
    source: { name: "Free-TV/IPTV", repository: "https://github.com/Free-TV/IPTV", playlist: FREE_TV_PLAYLIST },
    entryCount: entries,
    channelCount: list.length,
    groups: [...new Set(list.flatMap((c) => c.groups))].sort(),
    channels: list,
  };
}
