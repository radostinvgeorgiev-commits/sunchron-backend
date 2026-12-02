import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("application exposes working memory and permission controls", async () => {
  const [html, script] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  ]);

  assert.match(html, /id="memoryBtn"/u);
  assert.match(html, /id="permissionsBtn"/u);
  assert.match(html, /id="dataDrawer"/u);
  assert.match(html, /id="imagesBtn"/u);
  assert.match(html, /id="focusBtn"/u);
  assert.match(html, /id="toolsBtn"/u);
  assert.match(html, /id="workCenterBtn"/u);
  assert.match(html, /id="sidebarBackdrop"/u);
  assert.match(html, /Лична AI операционна система/u);
  assert.match(html, /Инструменти/u);
  assert.match(script, /fetch\(["']\/memory\/profile["']/u);
  assert.match(script, /fetch\(["']\/memory\/knowledge["']/u);
  assert.match(script, /fetch\(["']\/memory\/knowledge\/preview["']/u);
  assert.match(script, /fetch\(["']\/memory\/knowledge\/import["']/u);
  assert.match(script, /Избери ChatGPT JSON архив/u);
  assert.match(script, /Потвърди импорт/u);
  assert.match(script, /fetch\(["']\/permissions["']/u);
  assert.match(script, /MEMORY_DELETE_CONFIRMATION_REQUIRED/u);
  assert.match(script, /data-memory-edit/u);
  assert.match(script, /data-memory-policy/u);
  assert.match(script, /data-memory-policy="automatic"/u);
  assert.match(script, /automaticMemoryAvailable/u);
  assert.match(script, /avatar-automatic/u);
  assert.match(script, /cognitiveMemoryLabel/u);
  assert.match(script, /Семантична памет/u);
  assert.match(script, /Процедурна памет/u);
  assert.match(script, /Нужно е решение за противоречие/u);
  assert.match(script, /memoryId: item\.id/u);
  assert.match(script, /MEMORY_WRITE_CONFIRMATION_REQUIRED/u);
  assert.doesNotMatch(script, /x-confirm-memory-delete/u);
  assert.match(script, /elements\.imageInput\.click\(\)/u);
  assert.match(script, /function closeSidebar\(\)/u);
  assert.doesNotMatch(script, /function openModulesDrawer\(\)/u);
  assert.match(html, /task-journal\.js/u);
  assert.doesNotMatch(script, /function openFocusDrawer\(\)/u);
  assert.doesNotMatch(script, /Свързване на GitHub Copilot/u);
  assert.match(script, /function openToolsDrawer\(\)/u);
  assert.match(
    script,
    /<strong>\$\{escapeHtml\(chatText\("Снимки"\)\)\}<\/strong><p>\$\{escapeHtml\(chatText\("JPEG, PNG и WebP до 5 MB\. Чете ги Claude\."\)\)\}<\/p>[\s\S]*data-live-check="core:images"/u,
  );
  assert.doesNotMatch(script, /Снимки и файлове/u);
  assert.match(script, /fetch\(["']\/health\/integrations["']/u);
  assert.match(script, /tool\.id === "github-read" && !githubConnected/u);
  // "Работи" only after a live call; the rest say they are set up but unchecked.
  assert.match(script, /Работи · проверено/u);
  assert.match(script, /Настроен · без жива проверка/u);
  assert.match(script, /С какво започваме\?/u);
  assert.match(script, /item\.readOnly/u);
  assert.match(script, /fetch\(["']\/health\/ready["']/u);
  assert.match(script, /activeIntegrationsDisplay/u);
  assert.doesNotMatch(
    script,
    /checkOpenSearch|checkStorageStatus|opensearchFailures/iu,
  );
  assert.match(script, /инструмента са конфигурирани и изпълними/u);
  assert.match(script, /NovariumAI Code Write подготвя отделен branch/u);
  assert.match(script, /Писането е защитено/u);
  assert.doesNotMatch(script, /fetch\(["']\/opensearch-status["']/u);
  assert.match(html, /\/assets\/20261127-media-v4\/app\.js/u);
});
