const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_TIMEOUT_MS = 60000;
const MAX_CITY_LENGTH = 100;
const FORECAST_DAYS = 3;

export class WeatherServiceError extends Error {
  constructor(message, code, status = 502) {
    super(message);
    this.name = "WeatherServiceError";
    this.code = code;
    this.status = status;
  }
}

function invalidInput(message) {
  return new WeatherServiceError(message, "INVALID_INPUT", 400);
}

function isNumberInRange(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function validateTimeout(timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw invalidInput("timeoutMs трябва да е цяло число между 1 и 60000.");
  }
}

function parseTarget(input) {
  const hasLatitude = input.latitude !== undefined;
  const hasLongitude = input.longitude !== undefined;
  if (hasLatitude || hasLongitude) {
    if (!isNumberInRange(input.latitude, -90, 90) || !isNumberInRange(input.longitude, -180, 180)) {
      throw invalidInput("Невалидни координати.");
    }
    return { latitude: input.latitude, longitude: input.longitude };
  }

  const city = typeof input.city === "string" ? input.city.trim() : "";
  if (!city) {
    throw invalidInput("Липсва град или координати.");
  }
  if (city.length > MAX_CITY_LENGTH) {
    throw invalidInput("Името на града е твърде дълго.");
  }
  return { city };
}

async function fetchJson(url, { fetchImpl, timeoutMs }) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new WeatherServiceError("Услугата за времето не отговори навреме.", "UPSTREAM_TIMEOUT", 504);
    }
    throw new WeatherServiceError("Услугата за времето временно не е достъпна.", "UPSTREAM_UNAVAILABLE", 502);
  }

  if (!response.ok) {
    throw new WeatherServiceError(
      `Услугата за времето върна грешка ${response.status}.`,
      "UPSTREAM_ERROR",
      502,
    );
  }

  try {
    return await response.json();
  } catch {
    throw new WeatherServiceError("Невалиден отговор от услугата за времето.", "UPSTREAM_INVALID_RESPONSE", 502);
  }
}

async function geocodeCity(city, options) {
  const params = new URLSearchParams({
    name: city,
    count: "1",
    language: "bg",
    format: "json",
  });
  const data = await fetchJson(`${GEOCODING_URL}?${params}`, options);
  const place = Array.isArray(data?.results) ? data.results[0] : null;
  if (!place) {
    throw new WeatherServiceError("Не намерих такъв град.", "CITY_NOT_FOUND", 404);
  }
  if (!isNumberInRange(place.latitude, -90, 90) || !isNumberInRange(place.longitude, -180, 180)) {
    throw new WeatherServiceError("Невалиден отговор от услугата за времето.", "UPSTREAM_INVALID_RESPONSE", 502);
  }
  return {
    name: typeof place.name === "string" && place.name ? place.name : city,
    country: typeof place.country === "string" ? place.country : "",
    latitude: place.latitude,
    longitude: place.longitude,
    timezone: typeof place.timezone === "string" ? place.timezone : "",
  };
}

async function fetchForecast(location, options) {
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: "temperature_2m,weather_code,wind_speed_10m",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    forecast_days: String(FORECAST_DAYS),
    timezone: "auto",
  });
  const data = await fetchJson(`${FORECAST_URL}?${params}`, options);
  const current = data?.current;
  const daily = data?.daily;

  if (
    !current ||
    typeof current.temperature_2m !== "number" ||
    !daily ||
    !Array.isArray(daily.time)
  ) {
    throw new WeatherServiceError("Невалиден отговор от услугата за времето.", "UPSTREAM_INVALID_RESPONSE", 502);
  }

  return {
    timezone: typeof data.timezone === "string" ? data.timezone : "",
    current: {
      time: typeof current.time === "string" ? current.time : null,
      temperature: current.temperature_2m,
      windSpeed: typeof current.wind_speed_10m === "number" ? current.wind_speed_10m : null,
      weatherCode: typeof current.weather_code === "number" ? current.weather_code : null,
    },
    daily: daily.time.slice(0, FORECAST_DAYS).map((date, index) => ({
      date,
      weatherCode: daily.weather_code?.[index] ?? null,
      temperatureMax: daily.temperature_2m_max?.[index] ?? null,
      temperatureMin: daily.temperature_2m_min?.[index] ?? null,
      precipitationProbabilityMax: daily.precipitation_probability_max?.[index] ?? null,
    })),
  };
}

export async function getWeatherForecast(input, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  validateTimeout(timeoutMs);
  const source = input && typeof input === "object" ? input : {};
  const target = parseTarget(source);
  const options = { fetchImpl, timeoutMs };

  const location =
    "city" in target
      ? await geocodeCity(target.city, options)
      : { name: "", country: "", latitude: target.latitude, longitude: target.longitude, timezone: "" };

  const forecast = await fetchForecast(location, options);

  return {
    location: {
      name: location.name,
      country: location.country,
      latitude: location.latitude,
      longitude: location.longitude,
    },
    timezone: forecast.timezone || location.timezone,
    current: forecast.current,
    daily: forecast.daily,
  };
}
