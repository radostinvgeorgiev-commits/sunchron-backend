import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  _clearPartnerDrafts,
  calculateRevenueSplit,
  listPartnerDrafts,
  registerPartnerDraft,
  validatePartnerApplication,
} from "../src/services/partnerProgramService.js";

test("validatePartnerApplication enforces HTTPS URLs and 10-15% commission", () => {
  const invalid = validatePartnerApplication({
    companyName: "A",
    taxId: "123",
    websiteUrl: "http://example.com",
    apiEndpoint: "http://api.example.com/mcp",
    category: "unknown",
    commissionPercent: 25,
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 5);

  const valid = validatePartnerApplication({
    companyName: "BG SaaS OOD",
    taxId: "BG201234567",
    websiteUrl: "https://bgsaas.example",
    apiEndpoint: "https://api.bgsaas.example/mcp",
    category: "saas",
    commissionPercent: 12,
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.errors, []);
});

test("registerPartnerDraft hard-blocks personal memory access and requires user confirmation", () => {
  _clearPartnerDrafts();
  const saved = registerPartnerDraft({
    companyName: "Digital Courses EOOD",
    taxId: "BG205556667",
    websiteUrl: "https://courses.example",
    apiEndpoint: "https://courses.example/mcp",
    category: "courses",
    commissionPercent: 15,
    allowPersonalMemoryAccess: true,
    requireUserConfirmation: false,
  });
  assert.equal(saved.allowPersonalMemoryAccess, false);
  assert.equal(saved.requireUserConfirmation, true);
  assert.equal(saved.upfrontFeeEur, 0);
  assert.equal(listPartnerDrafts().length, 1);
});

test("calculateRevenueSplit computes 80/20 causes split accurately", () => {
  const split = calculateRevenueSplit(100, 15);
  assert.deepEqual(split, {
    grossAmount: 100,
    commissionPercent: 15,
    partnerPayout: 85,
    platformCommission: 15,
    causesAmount: 12,
    platformRetained: 3,
  });
  assert.throws(() => calculateRevenueSplit(0, 12));
  assert.throws(() => calculateRevenueSplit(100, 5));
});

test("public/partners.html exists with key B2B partner disclosures", () => {
  const html = fs.readFileSync(path.resolve("public/partners.html"), "utf8");
  assert.match(html, /За дигитални партньори/);
  assert.match(html, /0 €/);
  assert.match(html, /10–15%/);
  assert.match(html, /\/transparency/);
  assert.match(html, /\/help#contact/);
});
