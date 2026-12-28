import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildPickedModelBackupNote,
  chatModelChoiceLabel,
} from "../src/services/workModeService.js";

const source = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");

test("a picked model gets its full provider time, not the 30 s backup window", () => {
  assert.match(
    source,
    /const pickedAttemptTimeoutMs =\s*\(\(explicitChatModel \|\| autoModelTurn\) && attempts\.length > 1\) \|\| \(vertexAdded && ownBackups === 1\)\s*\? Math\.max\(\s*DEFAULT_AI_TIMEOUT_MS,\s*getAiProviderTimeoutMs\(attempts\[0\]\.provider\),?\s*\)/u,
  );
  assert.match(
    source,
    /index === 0 && pickedAttemptTimeoutMs\s*\? pickedAttemptTimeoutMs\s*: Math\.min\(\s*WORK_ATTEMPT_TIMEOUT_MS/u,
  );
  // The whole request leaves room for every backup after the picked model.
  assert.match(
    source,
    /Math\.max\(\s*DEFAULT_AI_TIMEOUT_MS,\s*pickedAttemptTimeoutMs \+ WORK_ATTEMPT_TIMEOUT_MS \* \(attempts\.length - 1\),?\s*\)/u,
  );
});

test("a backup answer says that the picked model did not answer", () => {
  assert.match(source, /answeredAttemptIndex = index;\s*break;/u);
  assert.match(source, /explicitChatModel && answeredAttemptIndex > 0/u);
  assert.match(source, /guardUnverifiedExecutionClaims\(shownReply,/u);
});

test("the backup note names the picked model and the one that answered", () => {
  assert.equal(chatModelChoiceLabel("grok"), "Grok 4.5");
  assert.equal(chatModelChoiceLabel("vertex-deepseek-v4.1-flash"), "DeepSeek V4.1 Flash");
  assert.equal(chatModelChoiceLabel("nope"), "");
  assert.equal(
    buildPickedModelBackupNote("Grok 4.5", "gemini-3.8-flash", "bg"),
    "⚠️ Избраният модел Grok 4.5 не отговори, затова отговаря резервният gemini-3.8-flash.",
  );
  assert.match(
    buildPickedModelBackupNote("Grok 4.5", "gemini-3.8-flash", "en"),
    /The model you picked, Grok 4\.5, did not answer, so the backup gemini-3\.8-flash answers instead\./u,
  );
  assert.equal(buildPickedModelBackupNote("", "gemini-3.8-flash"), "");
  assert.match(buildPickedModelBackupNote("Grok 4.5", ""), /затова отговаря резервен модел\./u);
});
