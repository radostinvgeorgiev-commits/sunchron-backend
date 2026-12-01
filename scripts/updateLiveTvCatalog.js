// Publisher-only snapshot: visitors load our static catalog, never GitHub scripts.
import { mkdir, writeFile } from "node:fs/promises";
import { parseLiveTvCatalog, FREE_TV_PLAYLIST } from "../src/services/liveTvCatalog.js";

const response = await fetch(FREE_TV_PLAYLIST, { signal: AbortSignal.timeout(30_000) });
if (!response.ok) throw new Error(`TV_PLAYLIST_HTTP_${response.status}`);
const catalog = parseLiveTvCatalog(await response.text());
if (catalog.channelCount < 1_000 || !catalog.channels.some((c) => c.countries.includes("BG"))) throw new Error("TV_CATALOG_INCOMPLETE");
await mkdir(new URL("../public/data/", import.meta.url), { recursive: true });
await writeFile(new URL("../public/data/live-tv-catalog.json", import.meta.url), `${JSON.stringify(catalog)}\n`);
console.log(`TV catalog: ${catalog.channelCount} channels, ${catalog.entryCount} entries, ${catalog.groups.length} groups; ${catalog.channels.filter((c) => c.streams.some((s) => s.kind !== "unavailable")).length} with a browser-compatible source.`);
