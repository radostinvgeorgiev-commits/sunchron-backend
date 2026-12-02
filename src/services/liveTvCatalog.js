import { tvSource } from "../../public/tv-source.mjs";

export const FREE_TV_PLAYLIST = "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8";
export const BULGARIAN_TV_PLAYLIST = "https://iptv-org.github.io/iptv/countries/bg.m3u";

const providerChannels = new Set([
  "amceurope", "animalplanet", "axnblack", "axncee", "axnwhite", "btvaction", "btvcinema", "btvcomedy", "btvlady",
  "cartoonnetworkcee", "cartoonitocee", "cinebox", "cinemax", "cinemax2", "cinemaxcentraleurope", "cinemax2centraleurope",
  "cinestar1bulgaria", "cinestaractionbulgaria", "diema", "diemafamily", "diemasport", "discoverychannel", "disneychannel",
  "ekids", "eurosport1", "eurosport2", "filmboxplusemotion", "filmboxpluslovecrime", "filmboxplusone", "h2", "history", "id",
  "kinonova", "maxsport1", "maxsport2", "maxsport3", "maxsport4", "moviestar", "nationalgeographic", "nationalgeographicwild",
  "nickelodeon", "nostalgia", "ring", "starchannel", "starcrime", "starlife", "tv1000", "viasatexplore", "viasathistory",
  "viasatkino", "viasatnature", "vivacomarena",
]);

function channelKey(id) {
  const value = id.toLowerCase();
  // The sources use different IDs for the same Bulgarian feed. Regional
  // variants of foreign channels retain their qualifiers and remain separate.
  if (value === "city.bg") return "citytv.bg";
  return value.includes(".bg@") ? value.split("@")[0] : value;
}

export function parseLiveTvCatalog(input, { now = () => new Date(), country, group, source } = {}) {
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
        group: (group || attributes["group-title"] || "Other").trim().slice(0, 100),
        country: (country || attributes["tvg-country"] || "").toUpperCase(),
      };
      continue;
    }
    if (!line || line.startsWith("#") || !metadata) continue;
    const source = tvSource(line);
    if (metadata.name) {
      entries += 1;
      const id = channelKey(metadata.id || `${metadata.group}:${metadata.name}`);
      const channel = channels.get(id) || { id, name: metadata.name, groups: [], countries: [], streams: [] };
      if (!channel.groups.includes(metadata.group)) channel.groups.push(metadata.group);
      if (/^[A-Z]{2}$/u.test(metadata.country) && !channel.countries.includes(metadata.country)) channel.countries.push(metadata.country);
      const needsProvider = country === "BG" && providerChannels.has(id.split(".")[0]);
      if (needsProvider) channel.access = "provider";
      if (source && !needsProvider && !channel.streams.some((s) => s.url === source.url)) channel.streams.push(source);
      channels.set(id, channel);
    }
    metadata = null;
  }
  const list = [...channels.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const channel of list) channel.streams.sort((a, b) => Number(a.kind === "unavailable") - Number(b.kind === "unavailable"));
  return {
    version: 1,
    updatedAt: now().toISOString(),
    source: source || { name: "Free-TV/IPTV", repository: "https://github.com/Free-TV/IPTV", playlist: FREE_TV_PLAYLIST },
    entryCount: entries,
    channelCount: list.length,
    groups: [...new Set(list.flatMap((c) => c.groups))].sort(),
    channels: list,
  };
}

export function mergeLiveTvCatalogs(catalogs, { now = () => new Date() } = {}) {
  const channels = new Map();
  for (const catalog of catalogs) for (const item of catalog.channels) {
    const id = channelKey(item.id);
    const current = channels.get(id);
    if (!current) {
      channels.set(id, { ...item, id, groups: [...item.groups], countries: [...item.countries], streams: [...item.streams] });
      continue;
    }
    current.groups = [...new Set([...current.groups, ...item.groups])];
    current.countries = [...new Set([...current.countries, ...item.countries])];
    if (item.access === "provider") { current.access = "provider"; current.streams = []; continue; }
    if (current.access !== "provider") for (const stream of item.streams) if (!current.streams.some((s) => s.url === stream.url)) current.streams.push(stream);
  }
  const list = [...channels.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const channel of list) channel.streams.sort((a, b) => Number(a.kind === "unavailable") - Number(b.kind === "unavailable"));
  return {
    version: 1, updatedAt: now().toISOString(), source: catalogs[0].source,
    sources: catalogs.map((catalog) => ({ ...catalog.source, channelCount: catalog.channelCount, entryCount: catalog.entryCount })),
    entryCount: catalogs.reduce((sum, catalog) => sum + catalog.entryCount, 0), channelCount: list.length,
    groups: [...new Set(list.flatMap((c) => c.groups))].sort(), channels: list,
  };
}
