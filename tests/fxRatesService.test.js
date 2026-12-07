import assert from "node:assert/strict";
import test from "node:test";
import { FxRatesServiceError, getExchangeRates } from "../src/services/fxRatesService.js";

test("getExchangeRates validates base currency, symbols, and amount", async () => {
  await assert.rejects(
    () => getExchangeRates({ base: "EURO" }),
    (err) => err instanceof FxRatesServiceError && err.code === "FX_INVALID_BASE",
  );
  await assert.rejects(
    () => getExchangeRates({ base: "EUR", amount: -5 }),
    (err) => err instanceof FxRatesServiceError && err.code === "FX_INVALID_AMOUNT",
  );
  await assert.rejects(
    () => getExchangeRates({ base: "EUR", symbols: ["123"] }),
    (err) => err instanceof FxRatesServiceError && err.code === "FX_INVALID_SYMBOLS",
  );
});

test("getExchangeRates returns ECB/Frankfurter rates cleanly", async () => {
  const result = await getExchangeRates(
    { base: "EUR", symbols: ["BGN", "USD"], amount: 100 },
    {
      fetchImpl: async (url) => {
        assert.match(url, /api\.frankfurter\.app\/latest\?amount=100&from=EUR&to=BGN%2CUSD$/u);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            amount: 100,
            base: "EUR",
            date: "2026-12-07",
            rates: { BGN: 195.58, USD: 108.5 },
          }),
        };
      },
    },
  );
  assert.equal(result.base, "EUR");
  assert.equal(result.rates.BGN, 195.58);
  assert.equal(result.rates.USD, 108.5);
});

test("getExchangeRates handles upstream failures cleanly", async () => {
  await assert.rejects(
    () => getExchangeRates({ base: "EUR", symbols: ["USD"] }, { fetchImpl: async () => ({ ok: false, status: 503 }) }),
    (err) => err instanceof FxRatesServiceError && err.code === "FX_UPSTREAM_ERROR",
  );
});
