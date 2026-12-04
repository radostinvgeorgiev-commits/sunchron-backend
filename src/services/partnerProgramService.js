import { randomUUID } from "node:crypto";

export const PARTNER_CATEGORIES = Object.freeze([
  "saas",
  "courses",
  "accounting",
  "translation",
  "bookings",
  "ai-tool",
  "digital-service",
]);

export const MIN_COMMISSION_PERCENT = 10;
export const MAX_COMMISSION_PERCENT = 15;
export const CAUSES_SHARE_PERCENT = 80;
export const PLATFORM_SHARE_PERCENT = 20;

const partnerDrafts = new Map();

function isHttpsUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function validatePartnerApplication(input = {}) {
  const errors = [];
  const companyName = typeof input.companyName === "string" ? input.companyName.trim() : "";
  const taxId = typeof input.taxId === "string" ? input.taxId.trim() : "";
  const category = typeof input.category === "string" ? input.category.trim().toLowerCase() : "";
  const commissionPercent = Number(input.commissionPercent);

  if (companyName.length < 2) errors.push("Името на фирмата е задължително.");
  if (taxId.length < 6) errors.push("Валиден ЕИК / данъчен номер е задължителен.");
  if (!isHttpsUrl(input.websiteUrl)) errors.push("Уебсайтът трябва да е валиден HTTPS адрес.");
  if (!isHttpsUrl(input.apiEndpoint)) errors.push("API / MCP адресът трябва да е валиден HTTPS адрес.");
  if (!PARTNER_CATEGORIES.includes(category)) errors.push("Невалидна категория дигитална услуга.");
  if (
    !Number.isFinite(commissionPercent) ||
    commissionPercent < MIN_COMMISSION_PERCENT ||
    commissionPercent > MAX_COMMISSION_PERCENT
  ) {
    errors.push("Комисионата трябва да е между 10% и 15%.");
  }

  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
  });
}

export function calculateRevenueSplit(grossAmount, commissionPercent = 12) {
  const gross = Number(grossAmount);
  const pct = Number(commissionPercent);
  if (!Number.isFinite(gross) || gross <= 0) {
    throw new Error("grossAmount must be a positive number");
  }
  if (!Number.isFinite(pct) || pct < MIN_COMMISSION_PERCENT || pct > MAX_COMMISSION_PERCENT) {
    throw new Error("commissionPercent must be between 10 and 15");
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  const platformCommission = round2((gross * pct) / 100);
  const partnerPayout = round2(gross - platformCommission);
  const causesAmount = round2((platformCommission * CAUSES_SHARE_PERCENT) / 100);
  const platformRetained = round2(platformCommission - causesAmount);

  return Object.freeze({
    grossAmount: round2(gross),
    commissionPercent: pct,
    partnerPayout,
    platformCommission,
    causesAmount,
    platformRetained,
  });
}

export function registerPartnerDraft(input = {}) {
  const validation = validatePartnerApplication(input);
  if (!validation.valid) {
    throw new Error(validation.errors.join(" "));
  }
  const record = Object.freeze({
    id: randomUUID(),
    companyName: input.companyName.trim().slice(0, 120),
    taxId: input.taxId.trim().slice(0, 40),
    websiteUrl: input.websiteUrl.trim(),
    apiEndpoint: input.apiEndpoint.trim(),
    category: input.category.trim().toLowerCase(),
    commissionPercent: Number(input.commissionPercent),
    upfrontFeeEur: 0,
    allowPersonalMemoryAccess: false,
    requireUserConfirmation: true,
    status: "pending_review",
    createdAt: new Date().toISOString(),
  });
  partnerDrafts.set(record.id, record);
  return record;
}

export function listPartnerDrafts() {
  return [...partnerDrafts.values()];
}

export function _clearPartnerDrafts() {
  partnerDrafts.clear();
}
