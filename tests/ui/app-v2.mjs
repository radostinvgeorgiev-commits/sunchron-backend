import assert from "node:assert/strict";

// Unified single-bar interface checks (mobile + desktop):
// - No bottom .v2-tabbar and no slide-out #sidebar drawer.
// - Top-left NovariumAI logo (#brandAccountBtn) opens the account/settings menu.
// - Single composer row: Аватар · Нов чат · История · Модели · Съвет · Специалисти · Още.
// - Специалисти, История and Още sheets load on demand.
async function verifyViewport(page, origin, viewport) {
  await page.setViewportSize(viewport);
  const moreRequests = [];
  const specialistsRequests = [];
  const historyRequests = [];
  const onRequest = (req) => {
    const url = req.url();
    if (url.includes("/v2/more.mjs")) moreRequests.push(url);
    if (url.includes("/v2/specialists.mjs")) specialistsRequests.push(url);
    if (url.includes("/v2/history.mjs")) historyRequests.push(url);
  };
  page.on("request", onRequest);

  try {
    await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
    await page.locator("#chatInput").waitFor({ state: "visible", timeout: 10000 });

    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.ui),
      "v2",
    );
    assert.equal(await page.locator(".v2-tabbar").count(), 0);
    assert.equal(await page.locator("#sidebar").isVisible(), false);

    // Top-left logo opens the account/settings menu.
    const logoBtn = page.locator("#brandAccountBtn");
    await logoBtn.waitFor({ state: "visible", timeout: 10000 });
    await logoBtn.click();
    const accountMenu = page.locator("#brandAccountMenu");
    await accountMenu.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await accountMenu.locator("#profileStatusBtn").isVisible(), true);
    assert.equal(await accountMenu.locator(".profile-menu-link[href='/plans']").isVisible(), true);
    assert.equal(await accountMenu.locator(".profile-menu-link[href='/privacy']").isVisible(), true);
    assert.equal(await accountMenu.locator("#sidebarLogoutBtn").isVisible(), true);
    await page.keyboard.press("Escape");
    await accountMenu.waitFor({ state: "hidden", timeout: 5000 });

    // Unified composer row has all requested buttons in order.
    const composerIds = await page.locator(".composer-pickers > *").evaluateAll((els) =>
      els.map((el) => el.id || el.className),
    );
    for (const id of [
      "composerAvatarBtn",
      "composerNewChatBtn",
      "composerHistoryBtn",
      "councilModeBtn",
      "composerPluginsBtn",
      "composerServicesBtn",
    ]) {
      assert.ok(composerIds.includes(id), `Missing ${id} in composer row: ${composerIds.join(", ")}`);
    }

    // Плъгини opens on demand.
    const sheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    await page.locator("#composerPluginsBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    const specialists = sheet.locator("[data-v2-specialist]");
    await specialists.first().waitFor({ timeout: 8000 });
    assert.ok((await specialists.count()) >= 13);
    assert.ok(specialistsRequests.length <= 1);
    await sheet.locator(".v2-sheet-close").click();

    // История opens on demand.
    await page.locator("#composerHistoryBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    assert.ok(historyRequests.length <= 1);
    await sheet.locator(".v2-sheet-close").click();

    // „Още“ opens on demand with Trust; no copies of Специалисти, История,
    // Аватар, the account menu, or the left bar's Търсене and Връзки.
    await page.locator("#composerServicesBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    assert.ok(moreRequests.length <= 1);
    assert.equal(await sheet.locator('[data-v2-sheet="search"]').count(), 0);
    assert.equal(await sheet.locator('[data-v2-sheet="trust"]').count(), 1);
    assert.equal(await sheet.locator('[data-v2-sheet="specialists"], [data-v2-sheet="history"]').count(), 0);
    assert.equal(await sheet.locator(".v2-theme, [data-v2-senior]").count(), 0);
    for (const label of ["Профил", "Планове", "Поверителност", "Изход", "Моят аватар", "Услуги", "Моите файлове"]) {
      assert.equal(await sheet.getByRole("button", { name: label, exact: true }).count(), 0, label);
    }
    await sheet.locator(".v2-sheet-close").click();
    // On a phone the left bar is behind ☰: press „Връзки“ there.
    await page.evaluate(() => document.getElementById("nvRailConnections").click());
    await page.waitForFunction(() => document.querySelector("[data-tool-card]"), null, { timeout: 8000 });
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.getElementById("closeDataDrawerBtn")?.click());

    // The themes and Режим за възрастни stay in the NovariumAI menu.
    await page.locator("#brandAccountBtn").click();
    await page.locator('#themeSwitcher [data-theme-choice="day"]').click();
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "day",
    );
    // The menu stays open after a theme is picked.
    await page.locator('#themeSwitcher [data-theme-choice="cosmos"]').click();
    await page.keyboard.press("Escape");

    // The internal browser is launched from the same Services sheet users see,
    // not from the legacy sidebar button (which is hidden in the v2 layout).
    await page.locator("#composerServicesBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByRole("button", { name: "Браузър", exact: true }).click();
    const browserPanel = page.locator("#nvWebPanel");
    await browserPanel.waitFor({ state: "visible", timeout: 5000 });
    await browserPanel.locator('[data-web="close"]').click();
    await browserPanel.waitFor({ state: "hidden", timeout: 5000 });

    await page.evaluate(() => { document.getElementById("projectsMenuBtn").hidden = true; });
    await page.locator("#composerServicesBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    const controlPanel = sheet.getByRole("button", { name: "Контролен панел", exact: true });
    assert.equal(await controlPanel.isVisible(), false);
    await sheet.locator(".v2-sheet-close").click();

    await page.evaluate(() => { document.getElementById("projectsMenuBtn").hidden = false; });
    await page.locator("#composerServicesBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    assert.equal(await controlPanel.isVisible(), true);
    await controlPanel.click();
    await page.waitForURL(new URL("/panel", origin).href);
  } finally {
    page.off("request", onRequest);
  }
}

// novariumai.com is the clean site for customers (РАДКО, 14.12.2026): even
// the owner sees no Проекти, Код, Работен център, Активност or Контролен
// панел there. A second browser opens the local copy under that name: its
// own name resolver sends novariumai.com to this computer.
async function customerSiteHidesOwnerTools(browser, origin) {
  const local = new URL(origin);
  const customer = `http://novariumai.com:${local.port}`;
  // The same Chrome the robot runs (CI gives it in CHROME_PATH).
  const customerBrowser = await browser.browserType().launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ["--no-sandbox", `--host-resolver-rules=MAP novariumai.com ${local.hostname}`],
  });
  const page = await customerBrowser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`${customer}/`, { waitUntil: "domcontentloaded" });
    await page.locator("#chatInput").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.evaluate(() => location.hostname), "novariumai.com");
    await page.waitForFunction(() => document.body.dataset.userRole === "owner", null, { timeout: 10000 });
    for (const id of ["projectsMenuBtn", "codeMenuBtn", "workCenterBtn", "activityBtn"]) {
      assert.equal(await page.locator(`#${id}`).evaluate((el) => el.hidden), true, id);
    }
    await page.locator("#composerServicesBtn").click();
    const sheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    await sheet.waitFor({ timeout: 5000 });
    await sheet.locator('[data-v2-sheet="trust"]').waitFor({ timeout: 5000 });
    for (const name of ["Контролен панел", "Проекти", "Код", "Работен център", "Активност"]) {
      assert.equal(await sheet.getByRole("button", { name, exact: true }).count(), 0, name);
    }
    // The customer's own services are all there.
    assert.equal(await sheet.locator('[data-v2-sheet="search"]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await customerBrowser.close();
  }
}

export async function appV2(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await verifyViewport(page, origin, { width: 390, height: 844 });
    await verifyViewport(page, origin, { width: 1280, height: 800 });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  await customerSiteHidesOwnerTools(browser, origin);
}
