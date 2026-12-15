import assert from "node:assert/strict";
import test from "node:test";

import { asksForWeather, detectCapabilityRequests } from "../src/routes/chat.js";
import { isWebSearchRequest } from "../src/services/webSearchService.js";
import { weatherCity } from "../src/tools/capabilityEngine.js";
import { readFileSync } from "node:fs";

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

test("the chat reads the weather in RADKO's own words, from Open-Meteo alone", () => {
  // RADKO 15.12: „потърси времето в София утре“ gave two different
  // forecasts (Open-Meteo and a web search); in Latin letters, nothing.
  for (const words of [
    "potyrsi v internet kakvo e vremeto v sofia utre",
    "potarsi vremeto v Sofia utre",
    "потърси времето в София утре",
    "kakvo shte e vremeto utre v plovdiv",
    "vreme sofia utre",
    "shte vali li utre",
    "kakva e prognozata za utre",
  ]) {
    const capabilities = detectCapabilityRequests(words).map((request) => request.capability);
    assert.ok(capabilities.includes("weather.read"), words);
    assert.ok(!capabilities.includes("web.search"), words);
  }
});

test("free time and other forecasts are not the weather", () => {
  for (const words of ["имам ли време утре за среща", "imam li vreme utre", "нямам време днес", "прогноза за продажбите", "колко време отнема"]) {
    assert.equal(asksForWeather(words), false, words);
  }
  // A search with no weather in it stays a search.
  assert.ok(detectCapabilityRequests("potarsi v internet cenata na bitcoin").some((request) => request.capability === "web.search"));
});

test("the town is read in Latin letters, small letters and two words", () => {
  assert.equal(weatherCity("kakvo shte e vremeto utre v plovdiv"), "Plovdiv");
  assert.equal(weatherCity("potarsi vremeto v Sofia utre"), "Sofia");
  assert.equal(weatherCity("прогноза за времето в Пловдив"), "Пловдив");
  assert.equal(weatherCity("времето в Пловдив утре"), "Пловдив");
  assert.equal(weatherCity("времето във Велико Търново"), "Велико Търново");
  assert.equal(weatherCity("weather in Varna tomorrow"), "Varna");
  assert.equal(weatherCity("какво е времето утре"), "");
});

test("the answer never says it searches when nothing ran", () => {
  const chat = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");
  assert.equal((chat.match(/Не пиши „ще потърся“/gu) || []).length, 2);
});
