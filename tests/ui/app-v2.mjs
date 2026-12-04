import assert from "node:assert/strict";

// The v2 shell (public/app-v2.js): off by default, on with ?ui=v2, four tabs
// on a phone that reach the existing app, "Още" loaded only when pressed, and
// the way back to the classic look.
export async function appV2(browser, origin) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    locale: "bg-BG",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const moreRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/v2/more.mjs"))
      moreRequests.push(request.url());
  });
  try {
    await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
    await page
      .locator("#chatInput")
      .waitFor({ state: "visible", timeout: 10000 });
    assert.equal(
      await page.locator(".v2-tabbar").count(),
      0,
      "v2 is on without being asked",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.ui),
      undefined,
    );

    await page.goto(`${origin}/?ui=v2`, { waitUntil: "domcontentloaded" });
    await page
      .locator(".v2-tabbar")
      .waitFor({ state: "visible", timeout: 10000 });
    const labels = await page.locator(".v2-tab").allInnerTexts();
    assert.deepEqual(
      labels.map((text) => text.trim()),
      ["Чат", "Моят ден", "Хора", "Още"],
    );
    assert.equal(moreRequests.length, 0, "„Още“ loaded before it was pressed");

    const bar = await page.locator(".v2-tabbar").boundingBox();
    const composer = await page
      .locator("#chat-container .composer-wrap")
      .boundingBox();
    assert.ok(
      composer.y + composer.height <= bar.y + 1,
      `the bar covers the composer: ${JSON.stringify({ composer, bar })}`,
    );

    await page.locator('[data-v2-tab="people"]').click();
    await page
      .locator(".community-dialog")
      .waitFor({ state: "visible", timeout: 10000 });
    assert.equal(
      await page.locator('[data-v2-tab="people"]').getAttribute("aria-current"),
      "page",
    );

    await page.locator('[data-v2-tab="chat"]').click();
    await page
      .locator(
        '.mobile-pane-switch [data-mobile-pane="chat"][aria-pressed="true"]',
      )
      .waitFor({ timeout: 5000 });
    assert.equal(await page.locator("#chatInput").isVisible(), true);

    await page.locator('[data-v2-tab="more"]').click();
    const sheet = page.locator(".v2-sheet[open]");
    await sheet.waitFor({ timeout: 5000 });
    assert.equal(moreRequests.length, 1);
    assert.equal(await sheet.locator(".v2-theme").count(), 4);
    await sheet.locator('.v2-theme[data-theme="day"]').click();
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "day",
    );
    await sheet.locator("[data-v2-senior]").check();
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.seniorMode),
      "true",
    );
    const tabHeight = (await page.locator('[data-v2-tab="chat"]').boundingBox())
      .height;
    assert.ok(
      tabHeight >= 56,
      `Старши режим keeps small buttons: ${tabHeight}`,
    );
    await sheet.locator("[data-v2-senior]").uncheck();
    await sheet.locator('.v2-theme[data-theme="cosmos"]').click();
    await sheet.locator(".v2-sheet-close").click();
    await page.locator('[data-v2-tab="more"]').click();
    await sheet.waitFor({ timeout: 5000 });
    assert.equal(moreRequests.length, 1, "„Още“ loaded twice");

    await sheet.locator("[data-v2-classic]").click();
    await page.waitForLoadState("domcontentloaded");
    await page
      .locator("#chatInput")
      .waitFor({ state: "visible", timeout: 10000 });
    assert.equal(
      await page.locator(".v2-tabbar").count(),
      0,
      "the classic look did not come back",
    );

    // On a computer v2 adds no bar; the classic layout stays.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${origin}/?ui=v2`, { waitUntil: "domcontentloaded" });
    await page
      .locator("#chatInput")
      .waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator(".v2-tabbar").isVisible(), false);
    await page.goto(`${origin}/?ui=classic`, { waitUntil: "domcontentloaded" });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
