import { test } from "node:test";
import assert from "node:assert/strict";

import { getWeatherForecast, WeatherServiceError } from "../src/services/weatherService.js";

const forecastBody = {
  timezone: "Europe/Sofia",
  current: {
    time: "2026-01-01T12:00",
    temperature_2m: 3.5,
    wind_speed_10m: 12.1,
    weather_code: 3,
  },
  daily: {
    time: ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"],
    weather_code: [3, 61, 0, 2],
    temperature_2m_max: [5, 6, 7, 8],
    temperature_2m_min: [-1, 0, 1, 2],
    precipitation_probability_max: [10, 80, 0, 20],
  },
};

const geocodingBody = {
  results: [
    {
      name: "Sofia",
      country: "Bulgaria",
      latitude: 42.7,
      longitude: 23.32,
      timezone: "Europe/Sofia",
    },
  ],
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url));
  };
  return { calls, fetchImpl };
}

test("rejects input without city or coordinates", async () => {
  await assert.rejects(
    () => getWeatherForecast({}, { fetchImpl: async () => jsonResponse(forecastBody) }),
    (error) => error instanceof WeatherServiceError && error.code === "INVALID_INPUT",
  );
});

test("rejects out-of-range coordinates", async () => {
  await assert.rejects(
    () => getWeatherForecast({ latitude: 123, longitude: 23 }, { fetchImpl: async () => jsonResponse(forecastBody) }),
    (error) => error instanceof WeatherServiceError && error.code === "INVALID_INPUT",
  );
});

test("rejects invalid timeoutMs", async () => {
  await assert.rejects(
    () => getWeatherForecast({ latitude: 42.7, longitude: 23.32 }, { fetchImpl: async () => jsonResponse(forecastBody), timeoutMs: 0 }),
    (error) => error instanceof WeatherServiceError && error.code === "INVALID_INPUT",
  );
});

test("looks up a city, then fetches its forecast", async () => {
  const { calls, fetchImpl } = recordingFetch((url) =>
    url.startsWith("https://geocoding-api.open-meteo.com/")
      ? jsonResponse(geocodingBody)
      : jsonResponse(forecastBody),
  );

  const result = await getWeatherForecast({ city: "София" }, { fetchImpl });

  assert.equal(calls.length, 2);
  const geocoding = new URL(calls[0].url);
  assert.equal(geocoding.origin + geocoding.pathname, "https://geocoding-api.open-meteo.com/v1/search");
  assert.equal(geocoding.searchParams.get("name"), "София");
  assert.equal(geocoding.searchParams.get("count"), "1");
  assert.equal(geocoding.searchParams.get("language"), "bg");
  assert.equal(geocoding.searchParams.get("format"), "json");

  const forecast = new URL(calls[1].url);
  assert.equal(forecast.origin + forecast.pathname, "https://api.open-meteo.com/v1/forecast");
  assert.equal(forecast.searchParams.get("latitude"), "42.7");
  assert.equal(forecast.searchParams.get("longitude"), "23.32");
  assert.equal(forecast.searchParams.get("forecast_days"), "3");

  assert.equal(result.location.name, "Sofia");
  assert.equal(result.current.temperature, 3.5);
  assert.equal(result.daily.length, 3);
  assert.equal(result.daily[0].date, "2026-01-01");
});

test("uses direct coordinates without calling geocoding", async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse(forecastBody));

  const result = await getWeatherForecast({ latitude: 42.7, longitude: 23.32 }, { fetchImpl });

  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).hostname, "api.open-meteo.com");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(result.location.name, "");
  assert.equal(result.location.latitude, 42.7);
  assert.equal(result.daily.length, 3);
});

test("reports an unknown city as CITY_NOT_FOUND", async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse({}));

  await assert.rejects(
    () => getWeatherForecast({ city: "Несъществуващ град" }, { fetchImpl }),
    (error) => error instanceof WeatherServiceError && error.code === "CITY_NOT_FOUND",
  );
});

test("reports an upstream HTTP error as UPSTREAM_ERROR", async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse({ error: true }, 500));

  await assert.rejects(
    () => getWeatherForecast({ latitude: 42.7, longitude: 23.32 }, { fetchImpl }),
    (error) => error instanceof WeatherServiceError && error.code === "UPSTREAM_ERROR",
  );
});

test("reports a network failure as UPSTREAM_UNAVAILABLE", async () => {
  const fetchImpl = async () => {
    throw new TypeError("fetch failed");
  };

  await assert.rejects(
    () => getWeatherForecast({ latitude: 42.7, longitude: 23.32 }, { fetchImpl }),
    (error) => error instanceof WeatherServiceError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("reports a timeout as UPSTREAM_TIMEOUT", async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
  };

  await assert.rejects(
    () => getWeatherForecast({ latitude: 42.7, longitude: 23.32 }, { fetchImpl, timeoutMs: 1000 }),
    (error) => error instanceof WeatherServiceError && error.code === "UPSTREAM_TIMEOUT",
  );
});

test("reports a malformed forecast as UPSTREAM_INVALID_RESPONSE", async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse({ unexpected: true }));

  await assert.rejects(
    () => getWeatherForecast({ latitude: 42.7, longitude: 23.32 }, { fetchImpl }),
    (error) => error instanceof WeatherServiceError && error.code === "UPSTREAM_INVALID_RESPONSE",
  );
});
