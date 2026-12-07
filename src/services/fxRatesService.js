const FRANKFURTER_BASE_URL = "https://api.frankfurter.app/latest";
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/u;
const DEFAULT_TIMEOUT_MS = 10_000;

export class FxRatesServiceError extends Error {
  constructor(message, code = "FX_RATES_ERROR", status = 502) {
    super(message);
    this.name = "FxRatesServiceError";
    this.code = code;
    this.status = status;
  }
}

export async function getExchangeRates(
  { base = "EUR", symbols = ["BGN", "USD", "GBP"], amount = 1 } = {},
  { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const cleanBase = String(base || "").trim().toUpperCase();
  if (!CURRENCY_CODE_PATTERN.test(cleanBase)) {
    throw new FxRatesServiceError("Невалидна базова валута (очаква се 3-буквен ISO код, напр. EUR).", "FX_INVALID_BASE", 400);
  }
  const cleanAmount = Number(amount);
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new FxRatesServiceError("Сумата трябва да е положително число.", "FX_INVALID_AMOUNT", 400);
  }
  const rawList = Array.isArray(symbols) ? symbols : [symbols];
  const cleanSymbols = [...new Set(rawList.map((s) => String(s || "").trim().toUpperCase()).filter((s) => s && s !== cleanBase))];
  if (!cleanSymbols.length || cleanSymbols.some((s) => !CURRENCY_CODE_PATTERN.test(s))) {
    throw new FxRatesServiceError("Невалидни целеви валути (очакват се 3-буквени ISO кодове).", "FX_INVALID_SYMBOLS", 400);
  }

  const params = new URLSearchParams({
    amount: String(cleanAmount),
    from: cleanBase,
    to: cleanSymbols.join(","),
  });

  try {
    const response = await fetchImpl(`${FRANKFURTER_BASE_URL}?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new FxRatesServiceError(
        `ЕЦБ/Frankfurter върна грешка HTTP ${response.status}.`,
        "FX_UPSTREAM_ERROR",
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }
    const data = await response.json();
    return {
      amount: data?.amount ?? cleanAmount,
      base: data?.base || cleanBase,
      date: data?.date || null,
      rates: data?.rates && typeof data.rates === "object" ? data.rates : {},
    };
  } catch (error) {
    if (error instanceof FxRatesServiceError) throw error;
    const isTimeout = error?.name === "AbortError" || error?.name === "TimeoutError";
    throw new FxRatesServiceError(
      isTimeout ? "Услугата за валутни курсове не отговори навреме." : "Връзката с ЕЦБ/Frankfurter не е достъпна.",
      isTimeout ? "FX_TIMEOUT" : "FX_NETWORK_ERROR",
      isTimeout ? 504 : 502,
    );
  }
}
