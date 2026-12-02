import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { tvSource } from "../public/tv-source.mjs";
import { parseLiveTvCatalog, mergeLiveTvCatalogs } from "../src/services/liveTvCatalog.js";

test("TV catalog deduplicates channels and retains international and Bulgarian groups", () => {
  const data = parseLiveTvCatalog(`#EXTM3U\n#EXTINF:-1 tvg-id="one.bg" tvg-name="One, TV" tvg-country="BG" group-title="Bulgaria",One\nhttps://media.example/one.m3u8\n#EXTINF:-1 tvg-id="one.bg" group-title="World",One\nhttps://media.example/one.m3u8\n#EXTINF:-1 tvg-id="two.fr" group-title="France",Two\nhttp://media.example/two.m3u8\n`);
  assert.equal(data.channelCount, 2);
  assert.equal(data.entryCount, 3);
  assert.equal(data.channels[0].name, "One, TV");
  assert.deepEqual(data.channels[0].groups, ["Bulgaria", "World"]);
  assert.equal(data.channels[0].streams.length, 1);
  assert.equal(data.channels[1].streams[0].kind, "unavailable");
  assert.throws(() => parseLiveTvCatalog("<html>no playlist</html>"), /INVALID_TV_PLAYLIST/u);
});
test("TV sources reject executable URLs, credentials and local network destinations", () => {
  for (const input of [
    "javascript:alert(1)",
    "data:text/html,test",
    "https://user:pass@tv.example/x.m3u8",
    "https://tv.example/x.m3u8?token=example-secret",
    "https://tv.example/x.m3u8?api_key=example-secret",
    "https://127.0.0.1/x.m3u8",
    "https://10.2.3.4/x.m3u8",
    "https://[::1]/x.m3u8",
    "https://metadata.google.internal/x.m3u8",
  ]) assert.equal(tvSource(input), null);
  assert.equal(tvSource("https://youtube.com.attacker.example/watch?v=6qUjB5R8Dx8").kind, "unavailable");
  assert.equal(tvSource("https://www.youtube.com/channel/UCU1i6qBMjY9El6q5L2OK8hA/live").kind, "youtube");
  assert.equal(tvSource("https://tv.example/main.m3u8").kind, "hls");
});
test("TV snapshot includes the whole package, Bulgarian channels and no private credentials", () => {
  const data = JSON.parse(readFileSync(new URL("../public/data/live-tv-catalog.json", import.meta.url), "utf8"));
  assert(data.channelCount > 2_000);
  assert(data.entryCount >= 2_190);
  assert(data.groups.length > 90);
  assert(data.channels.filter((c) => c.countries.includes("BG")).length >= 89);
  assert.equal(data.sources.length, 2);
  assert.equal(data.channels.filter((c) => c.id === "citytv.bg").length, 1);
  assert.equal(data.channels.filter((c) => /^bnt[1-4]\.bg$/u.test(c.id)).length, 4);
  for (const channel of data.channels) for (const source of channel.streams) {
    assert(tvSource(source.url));
    assert.equal(new URL(source.url).username, "");
    assert.equal(new URL(source.url).password, "");
  }
});
test("Bulgarian catalog merges alternate IDs and URLs while retaining each source's attribution", () => {
  const first = parseLiveTvCatalog('#EXTM3U\n#EXTINF:-1 tvg-id="City.bg" group-title="Bulgaria",City TV\nhttps://media.example/city.m3u8\n');
  const second = parseLiveTvCatalog('#EXTM3U\n#EXTINF:-1 tvg-id="CityTV.bg@HD",City HD\nhttps://media.example/city-hd.m3u8\n#EXTINF:-1 tvg-id="TV1.bg",TV1\nhttps://media.example/tv1.m3u8\n', { country: "BG", group: "Bulgaria", source: { name: "IPTV-org" } });
  const data = mergeLiveTvCatalogs([first, second]);
  assert.equal(data.channelCount, 2);
  assert.equal(data.entryCount, 3);
  assert.equal(data.channels[0].name, "City TV");
  assert.equal(data.channels[0].streams.length, 2);
  assert.deepEqual(data.channels[0].countries, ["BG"]);
  assert.equal(data.sources[1].name, "IPTV-org");
});
test("subscription channels in the supplemental catalog are labelled without exposing unverified relays", () => {
  const data = parseLiveTvCatalog('#EXTM3U\n#EXTINF:-1 tvg-id="DiemaSport.bg",Diema Sport\nhttps://relay.example/channel.m3u8\n', { country: "BG", group: "Bulgaria" });
  assert.equal(data.channels[0].access, "provider");
  assert.deepEqual(data.channels[0].streams, []);
});
