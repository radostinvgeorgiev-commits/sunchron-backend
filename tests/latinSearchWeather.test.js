import assert from "node:assert/strict";
import test from "node:test";

import { asksForWeather, detectCapabilityRequests } from "../src/routes/chat.js";
import { isWebSearchRequest } from "../src/services/webSearchService.js";

// RADKO 14.12: „potyrsi v internet kakvo e vremeto v sofia utre“ ran no
// search and no weather on the live site: the words were read only in Cyrillic.

test("a web search typed in Latin letters is a web search", () => {
  assert.equal(isWebSearchRequest("potyrsi v internet kakvo e vremeto v sofia utre"), true);
  assert.equal(isWebSearchRequest("potarsi w internet cenata na bitcoin"), true);
  assert.equal(isWebSearchRequest("Потърси в интернет курса на еврото"), true);
  assert.equal(isWebSearchRequest("web search for node 24"), true);
  assert.equal(isWebSearchRequest("kakvo misli za men"), false);
});

test("the weather typed in Latin letters is the weather, also with a small town letter", () => {
  assert.equal(asksForWeather("kakvo e vremeto v sofia utre"), true);
  assert.equal(asksForWeather("Какво е времето в София"), true);
  assert.equal(asksForWeather("vremeto za plovdiv"), true);
  assert.equal(asksForWeather("ne iskam nishto"), false);
});

test("the chat finds both tools in RADKO's own words", () => {
  const capabilities = detectCapabilityRequests("potyrsi v internet kakvo e vremeto v sofia utre").map(
    (request) => request.capability,
  );
  assert.ok(capabilities.includes("web.search"));
  assert.ok(capabilities.includes("weather.read"));
});
