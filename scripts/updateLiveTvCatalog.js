// Publisher-only snapshot: visitors load our static catalog, never GitHub scripts.
import { mkdir, writeFile } from "node:fs/promises";
import { parseLiveTvCatalog, mergeLiveTvCatalogs, FREE_TV_PLAYLIST, BULGARIAN_TV_PLAYLIST } from "../src/services/liveTvCatalog.js";

const inputs = await Promise.all([FREE_TV_PLAYLIST, BULGARIAN_TV_PLAYLIST].map(async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`TV_PLAYLIST_HTTP_${response.status}`);
  return response.text();
}));
const base = parseLiveTvCatalog(inputs[0]);
const bulgarian = parseLiveTvCatalog(inputs[1], { country: "BG", group: "Bulgaria", source: { name: "IPTV-org · Bulgaria", repository: "https://github.com/iptv-org/iptv", playlist: BULGARIAN_TV_PLAYLIST } });
if (bulgarian.channelCount < 60) throw new Error("BULGARIAN_TV_CATALOG_INCOMPLETE");
const catalog = mergeLiveTvCatalogs([base, bulgarian]);
if (catalog.channelCount < 1_000 || !catalog.channels.some((c) => c.countries.includes("BG"))) throw new Error("TV_CATALOG_INCOMPLETE");
await mkdir(new URL("../public/data/", import.meta.url), { recursive: true });
await writeFile(new URL("../public/data/live-tv-catalog.json", import.meta.url), `${JSON.stringify(catalog)}\n`);
console.log(`TV catalog: ${catalog.channelCount} channels, ${catalog.channels.filter((c) => c.countries.includes("BG")).length} Bulgarian entries; ${catalog.channels.filter((c) => c.streams.some((s) => s.kind !== "unavailable")).length} with a browser-compatible source.`);
