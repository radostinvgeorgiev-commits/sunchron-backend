import assert from "node:assert/strict";
import test from "node:test";
import { executeCapability, isToolExecutable } from "../src/tools/capabilityEngine.js";
import { getTool, registerCoreTools, resetToolRegistryForTests } from "../src/tools/toolRegistry.js";
import { detectCapabilityRequests } from "../src/routes/chat.js";

test.beforeEach(() => resetToolRegistryForTests());

test("registers Open-Meteo Weather, ECB FX Rates, and CoinGecko Market as zero-key executable tools", () => {
  registerCoreTools();
  for (const [id, cap] of [
    ["open-meteo-weather", "weather.read"],
    ["ecb-fx-rates", "fx.read"],
    ["coingecko-market", "market.read"],
  ]) {
    const tool = getTool(id);
    assert.ok(tool, `${id} should be registered`);
    assert.equal(tool.requiresConfirmation, false);
    assert.deepEqual(tool.capabilities, [cap]);
    assert.equal(isToolExecutable(id), true);
  }
});

test("detectCapabilityRequests routes weather, FX rates, and crypto price queries to live connectors", () => {
  assert.equal(
    detectCapabilityRequests("Какво е времето във Варна?").some((r) => r.capability === "weather.read"),
    true,
  );
  assert.equal(
    detectCapabilityRequests("Покажи валутните курсове на еврото").some((r) => r.capability === "fx.read"),
    true,
  );
  assert.equal(
    detectCapabilityRequests("Каква е цената на Bitcoin днес?").some((r) => r.capability === "market.read"),
    true,
  );
});

test("live free connectors execute cleanly with mocked fetch and zero API keys", async () => {
  const fx = await executeCapability("fx.read", {
    message: "100 EUR",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ amount: 100, base: "EUR", date: "2026-12-07", rates: { BGN: 195.58, USD: 108.5 } }),
    }),
  });
  assert.match(fx.output, /195\.58/u);

  const market = await executeCapability("market.read", {
    message: "Цена на bitcoin",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ bitcoin: { eur: 88000, usd: 95000, eur_24h_change: 1.5 } }),
    }),
  });
  assert.match(market.output, /88000/u);

  let weatherStep = 0;
  const weather = await executeCapability("weather.read", {
    message: "Времето във Варна",
    fetchImpl: async () => {
      if (weatherStep++ === 0) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ results: [{ name: "Варна", latitude: 43.21, longitude: 27.91, country: "Bulgaria" }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          current: { temperature_2m: 14, wind_speed_10m: 12, weather_code: 1 },
          daily: { time: ["2026-12-07"], temperature_2m_min: [8], temperature_2m_max: [15], weather_code: [1] },
        }),
      };
    },
  });
  assert.match(weather.output, /Варна/u);
});
