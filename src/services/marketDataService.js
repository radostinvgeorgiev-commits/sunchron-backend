const COINGECKO_SIMPLE_PRICE_URL = "https://api.coingecko.com/api/v3/simple/price";
const ID_PATTERN = /^[a-z0-9-]{1,64}$/u;
const CURRENCY_PATTERN = /^[a-z]{3,5}$/u;
const DEFAULT_TIMEOUT_MS = 10_000;

export class MarketDataServiceError extends Error {
  constructor(message, code = "MARKET_DATA_ERROR", status = 502) {
    super(message);
    this.name = "MarketDataServiceError";
    this.code = code;
    this.status = status;
  }
}

export async function getCryptoPrices(
  { ids = ["bitcoin", "ethereum"], vsCurrencies = ["eur", "usd"] } = {},
  { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : [ids]).map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))].slice(0, 10);
  const cleanVs = [...new Set((Array.isArray(vsCurrencies) ? vsCurrencies : [vsCurrencies]).map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))].slice(0, 5);

  if (!cleanIds.length || cleanIds.some((id) => !ID_PATTERN.test(id))) {
    throw new MarketDataServiceError("Невалидни крипто идентификатори (напр. bitcoin, ethereum).", "MARKET_INVALID_IDS", 400);
  }
  if (!cleanVs.length || cleanVs.some((c) => !CURRENCY_PATTERN.test(c))) {
    throw new MarketDataServiceError("Невалидни валути за котировка (напр. eur, usd).", "MARKET_INVALID_CURRENCIES", 400);
  }

  const params = new URLSearchParams({
    ids: cleanIds.join(","),
    vs_currencies: cleanVs.join(","),
    include_24hr_change: "true",
  });

  try {
    const response = await fetchImpl(`${COINGECKO_SIMPLE_PRICE_URL}?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new MarketDataServiceError(
        `CoinGecko върна грешка HTTP ${response.status}.`,
        "MARKET_UPSTREAM_ERROR",
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }
    const data = await response.json();
    return {
      source: "coingecko",
      readOnly: true,
      prices: data && typeof data === "object" ? data : {},
    };
  } catch (error) {
    if (error instanceof MarketDataServiceError) throw error;
    const isTimeout = error?.name === "AbortError" || error?.name === "TimeoutError";
    throw new MarketDataServiceError(
      isTimeout ? "Пазарните данни не отговориха навреме." : "Връзката с CoinGecko не е достъпна.",
      isTimeout ? "MARKET_TIMEOUT" : "MARKET_NETWORK_ERROR",
      isTimeout ? 504 : 502,
    );
  }
}
