import assert from "node:assert/strict";
import test from "node:test";
import { getCryptoPrices, MarketDataServiceError } from "../src/services/marketDataService.js";

test("getCryptoPrices validates ids and vsCurrencies", async () => {
  await assert.rejects(
    () => getCryptoPrices({ ids: ["bad id!"] }),
    (err) => err instanceof MarketDataServiceError && err.code === "MARKET_INVALID_IDS",
  );
  await assert.rejects(
    () => getCryptoPrices({ ids: ["bitcoin"], vsCurrencies: ["$$$"] }),
    (err) => err instanceof MarketDataServiceError && err.code === "MARKET_INVALID_CURRENCIES",
  );
});

test("getCryptoPrices returns read-only spot prices from CoinGecko", async () => {
  const result = await getCryptoPrices(
    { ids: ["bitcoin", "ethereum"], vsCurrencies: ["eur", "usd"] },
    {
      fetchImpl: async (url) => {
        assert.match(url, /api\.coingecko\.com\/api\/v3\/simple\/price/u);
        assert.match(url, /include_24hr_change=true/u);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            bitcoin: { eur: 88000, usd: 95000, eur_24h_change: 2.1 },
            ethereum: { eur: 3200, usd: 3450, eur_24h_change: -0.5 },
          }),
        };
      },
    },
  );
  assert.equal(result.readOnly, true);
  assert.equal(result.prices.bitcoin.eur, 88000);
});

test("getCryptoPrices maps upstream errors to MarketDataServiceError", async () => {
  await assert.rejects(
    () => getCryptoPrices({ ids: ["bitcoin"] }, { fetchImpl: async () => ({ ok: false, status: 429 }) }),
    (err) => err instanceof MarketDataServiceError && err.code === "MARKET_UPSTREAM_ERROR" && err.status === 429,
  );
});
