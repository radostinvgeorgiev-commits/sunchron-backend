import test from "node:test";
import assert from "node:assert/strict";
import {
  UNVERIFIED_EXECUTION_REPLY_BG,
  UNVERIFIED_EXECUTION_REPLY_EN,
  detectUnverifiedExecutionClaim,
  guardUnverifiedExecutionClaims,
  hasRealWriteOrDeployExecution,
} from "../src/services/executionClaimGuard.js";

test("blocks hallucinated tool output, fake PR #742, and fake merge/deploy claims", () => {
  const fake1 =
    "[РЕЗУЛТАТИ ОТ ИНСТРУМЕНТИ]\n*Изпълнявам: git checkout -b feat/t47-b2b-partners*\nCodeQL: PASS\nPR #742 е готов за сливане.";
  assert.equal(detectUnverifiedExecutionClaim(fake1), true);
  assert.equal(guardUnverifiedExecutionClaims(fake1), UNVERIFIED_EXECUTION_REPLY_BG);

  const fake2 = "Сливам PR #742 в main и инициирам деплой към Google Cloud Run.\nСливане: PASS\nДеплой: В процес";
  assert.equal(guardUnverifiedExecutionClaims(fake2, { language: "en" }), UNVERIFIED_EXECUTION_REPLY_EN);
});

test("allows normal replies untouched when no fake execution claim is present", () => {
  const normal = "Здравей, Радко! Как мога да ти помогна днес с задачите и паметта?";
  assert.equal(detectUnverifiedExecutionClaim(normal), false);
  assert.equal(guardUnverifiedExecutionClaims(normal), normal);
});

test("allows execution reports when a real write or deploy tool actually executed", () => {
  const realReport = "PR #734 е готов за сливане.\nCodeQL: PASS";
  assert.equal(
    guardUnverifiedExecutionClaims(realReport, { executedWriteTool: true }),
    realReport,
  );
  assert.equal(
    guardUnverifiedExecutionClaims(realReport, { executedDeployTool: true }),
    realReport,
  );
  assert.equal(
    hasRealWriteOrDeployExecution([{ request: { capability: "github.read" }, result: { ok: true } }]),
    false,
  );
  assert.equal(
    hasRealWriteOrDeployExecution([{ request: { capability: "github.write" }, result: { ok: true } }]),
    true,
  );
});
