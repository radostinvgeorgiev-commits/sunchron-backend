import assert from "node:assert/strict";
import { createHash } from "node:crypto";

// One four-section responsive rail; actual user-facing routes and lazy sheets.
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
    await page.goto(`${origin}/?lang=bg`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.NovariumLocale.ready);
    await page.locator("#chatInput").waitFor({ state: "visible", timeout: 10000 });

    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.ui),
      "v2",
    );
    assert.equal(await page.locator(".v2-tabbar").count(), 0); // no duplicate rail
    assert.equal(await page.locator("#sidebar").isVisible(), false);
    assert.deepEqual(await page.locator("#nvRail .nv-rail-main button").evaluateAll((buttons) => buttons.map((button) => button.textContent.trim())), ["Чат", "Моят ден", "Хора", "Още"]);
    for (const id of ["#nvRailChat", "#nvRailDay", "#nvRailPeople", "#nvRailMore", "#nvRailNew", "#nvRailAll", "#nvRailSearch"]) assert.equal(await page.locator(id).isVisible(), true);
    const rail = await page.locator("#nvRail").boundingBox();
    const compose = await page.locator("#chatInput").boundingBox();
    assert.ok(viewport.width < 901 ? rail.y >= compose.y + compose.height : compose.x >= rail.x + rail.width, "rail covers input");

    // Top-left logo opens the account/settings menu.
    const logoBtn = page.locator("#brandAccountBtn");
    await logoBtn.waitFor({ state: "visible", timeout: 10000 });
    await logoBtn.click();
    const accountMenu = page.locator("#brandAccountMenu");
    await accountMenu.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await accountMenu.locator("#profileStatusBtn").isVisible(), true);
    assert.equal(await accountMenu.locator("#profileToolsBtn").isVisible(), true);
    assert.equal(await accountMenu.locator("#profileConnectionsBtn").isVisible(), true);
    for (const [label, pathname] of [["Планове", "/plans"], ["Поверителност", "/privacy"]]) {
      const link = accountMenu.getByRole("link", { name: label, exact: true });
      assert.equal(await link.isVisible(), true, `${label}: visible profile link`);
      assert.equal(await link.evaluate((node) => new URL(node.href).pathname), pathname);
    }
    assert.equal(await accountMenu.locator("#sidebarLogoutBtn").isVisible(), true);
    await page.keyboard.press("Escape");
    await accountMenu.waitFor({ state: "hidden", timeout: 5000 });

    const composerIds = await page.locator(".composer-pickers > *").evaluateAll((els) => els.map((el) => el.id || el.className));
    assert.deepEqual(composerIds, ["model-title", "composerPluginsBtn", "composerAvatarTaskBtn"]);
    for (const id of ["composerAvatarBtn", "composerNewChatBtn", "composerHistoryBtn", "composerServicesBtn"]) assert.equal(await page.locator(`#${id}`).count(), 0);
    await page.click("#modelPickerBtn");
    assert.equal(await page.locator("#modelPickerMenu #councilModeBtn").isVisible(), true);
    await page.keyboard.press("Escape");

    // Advice presets stay searchable and execution is not assumed.
    const sheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    await page.locator("#composerPluginsBtn").click();
    await sheet.waitFor({ timeout: 5000 });
    const specialists = sheet.locator("[data-v2-specialist]");
    await specialists.first().waitFor({ timeout: 8000 });
    assert.ok((await specialists.count()) <= 8);
    await sheet.locator("[data-v2-specialist-category]").selectOption("all");
    assert.ok((await specialists.count()) >= 13);
    await sheet.getByRole("searchbox").fill("accountant");
    assert.equal(await sheet.locator('[data-v2-specialist="accountant"]').count(), 1);
    await sheet.locator('[data-v2-specialist="accountant"]').click();
    assert.match(await page.locator(".avatar-composer-label").innerText(), /Счетоводител/u);
    await page.locator("#composerPluginsBtn").click();
    await sheet.locator("[data-v2-assistant-reset]").click();
    assert.match(await page.locator(".avatar-composer-label").innerText(), /Моят аватар/u);
    assert.ok(specialistsRequests.length <= 1);

    // История opens on demand.
    await page.locator("#nvRailAll").click();
    await sheet.waitFor({ timeout: 5000 });
    assert.ok(historyRequests.length <= 1);
    await sheet.locator(".v2-sheet-close").click();

    // „Още“ opens secondary destinations; account, history/search and
    // personal connections have their own canonical entrances.
    await page.locator("#nvRailMore").click();
    await sheet.waitFor({ timeout: 5000 });
    assert.ok(moreRequests.length <= 1);
    assert.equal(await sheet.locator('[data-v2-sheet="search"]').count(), 0);
    assert.equal(await sheet.locator('[data-v2-sheet="trust"]').count(), 1);
    assert.equal(await sheet.locator('[data-v2-sheet="specialists"]').count(), 1);
    assert.equal(await sheet.locator('[data-v2-sheet="history"]').count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Библиотека", exact: true }).count(), 1);
    assert.equal(await sheet.getByRole("button", { name: "Пазар и услуги", exact: true }).count(), 1);
    assert.equal(await sheet.getByRole("button", { name: "Канали", exact: true }).count(), 1);
    assert.equal(await sheet.getByRole("button", { name: "Моят аватар", exact: true }).count(), 1);
    assert.equal(await sheet.locator(".v2-theme, [data-v2-senior]").count(), 0);
    for (const label of ["Профил", "Планове", "Поверителност", "Изход", "Услуги", "Моите файлове"]) {
      assert.equal(await sheet.getByRole("button", { name: label, exact: true }).count(), 0, label);
    }
    await sheet.locator(".v2-sheet-close").click();
    await page.locator("#brandAccountBtn").click();
    await page.locator("#profileToolsBtn").click();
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

    // Senior mode increases targets without covering the input.
    await page.locator("#brandAccountBtn").click();
    await page.locator("#seniorModeBtn").click();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#nvRailDay").isVisible(), true);
    assert.ok((await page.locator("#nvRailDay").boundingBox()).height >= 44);
    await page.locator("#chatInput").fill("Проверка Старши режим");
    assert.equal(await page.locator("#chatInput").inputValue(), "Проверка Старши режим");
    await page.locator("#chatInput").clear();
    await page.locator("#brandAccountBtn").click();
    await page.locator("#seniorModeBtn").click();
    await page.keyboard.press("Escape");
    await page.locator("#nvRailDay").focus();
    await page.keyboard.press("Enter");
    await sheet.getByRole("button", { name: "Покажи деня ми" }).waitFor();
    await sheet.locator(".v2-sheet-close").click();
    const failPreview = (route) => route.fulfill({ status: 503, body: "offline" });
    const previewUrl = /\/api\/(?:dm(?:\/ice-servers)?|community|media)$/u;
    await page.route(previewUrl, failPreview);
    await page.locator("#nvRailPeople").click();
    const direct = sheet.locator("[data-v2-people-direct]");
    await direct.waitFor();
    assert.equal(await direct.locator("button").count(), 4);
    await sheet.getByRole("tab", { name: "Стена" }).click();
    await sheet.getByText("Не можах да заредя това сега.", { exact: false }).waitFor();
    assert.equal(await direct.getByRole("button", { name: "Отвори стената" }).isVisible(), true);
    await sheet.getByRole("tab", { name: "Канали" }).click();
    await sheet.getByText("Не можах да заредя това сега.", { exact: false }).waitFor();
    assert.equal(await direct.getByRole("button", { name: "Отвори каналите" }).isVisible(), true);
    await page.unroute(previewUrl, failPreview);
    await direct.getByRole("button", { name: "Всички разговори и обаждания" }).click();
    await page.locator(".community-dialog").waitFor({ state: "visible" });
    await page.locator(".community-dialog .share-close").click();
    await page.locator("#composerPluginsBtn").click();
    await sheet.getByRole("searchbox").fill("lawyer");
    await sheet.locator('[data-v2-specialist-market="lawyer"]').click();
    await page.locator('.community-dialog [data-pane="services"]').waitFor({ state: "visible" });
    await page.locator(".community-dialog .share-close").click();

    // The internal browser is launched from the same Services sheet users see,
    // not from the legacy sidebar button (which is hidden in the v2 layout).
    await page.locator("#nvRailMore").click();
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByRole("button", { name: "Браузър", exact: true }).click();
    const browserPanel = page.locator("#nvWebPanel");
    await browserPanel.waitFor({ state: "visible", timeout: 5000 });
    await browserPanel.locator('[data-web="close"]').click();
    await browserPanel.waitFor({ state: "hidden", timeout: 5000 });

    await page.evaluate(() => { document.getElementById("projectsMenuBtn").hidden = true; });
    await page.locator("#nvRailMore").click();
    await sheet.waitFor({ timeout: 5000 });
    const controlPanel = sheet.getByRole("button", { name: "Контролен панел", exact: true });
    assert.equal(await controlPanel.isVisible(), false);
    await sheet.locator(".v2-sheet-close").click();

    await page.evaluate(() => { document.getElementById("projectsMenuBtn").hidden = false; });
    await page.locator("#nvRailMore").click();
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
  const page = await customerBrowser.newPage({ viewport: { width: 1280, height: 800 }, locale: "bg-BG" });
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
    await page.locator("#nvRailMore").click();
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

// Two isolated stub profiles verify that the UI reads only the server's
// own scoped collection and does not invent a successful result. Production
// account separation and backend permission enforcement are separate tests.
async function personalSkillFlow(browser, origin) {
  const ownerPage = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "bg-BG" });
  let other;
  try {
    await ownerPage.goto(origin);
    const firstIdentity = (await (await ownerPage.request.get(`${origin}/api/auth/session`)).json()).user;
    await ownerPage.locator("#composerPluginsBtn").click();
    const sheet = ownerPage.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    const skill = sheet.locator('[data-v2-personal-skill="secretary/draft-file"]');
    await skill.getByRole("button", { name: "Започни задача" }).click();
    await skill.locator('[name="recipient"]').fill("robot@example.test");
    await skill.locator('[name="subject"]').fill("Синтетичен тест на задача");
    await skill.locator('[name="purpose"]').fill("Само чернова. Не изпращай.");
    await skill.getByRole("button", { name: /Започни сега/ }).click();
    await skill.getByText("Услугата върна резултат.", { exact: false }).waitFor();
    await skill.getByRole("button", { name: "Виж задачите ми" }).click();
    const job = ownerPage.locator('[data-v2-day-run]').filter({ hasText: "Чернова на имейл" });
    await job.getByText("Завършена", { exact: true }).waitFor();
    const artifact = job.getByRole("link", { name: /email-draft.txt/ });
    await artifact.waitFor();
    const path = await artifact.getAttribute("href");
    assert.match(await job.innerText(), /personal-email-draft/);
    const result = await ownerPage.request.get(new URL(path, origin).href);
    assert.equal(result.ok(), true);
    assert.match(await job.innerText(), new RegExp(createHash("sha256").update(await result.body()).digest("hex")));
    await fetch(`${origin}/__robot/member-session`);
    other = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "bg-BG" });
    await other.goto(origin);
    const secondIdentity = (await (await other.request.get(`${origin}/api/auth/session`)).json()).user;
    assert.notEqual(firstIdentity.id, secondIdentity.id);
    assert.equal(secondIdentity.role, "member");
    await other.locator("#nvRailDay").click();
    await other.getByText("Няма задачи в този списък.").last().waitFor();
    assert.equal(await other.locator('[data-v2-day-run]').filter({ hasText: "Чернова на имейл" }).count(), 0);
    assert.equal((await other.request.get(new URL(path, origin).href)).status(), 404);
    await fetch(`${origin}/__robot/member-session?on=0`);
    ownerPage.once("dialog", (dialog) => dialog.accept());
    await job.getByRole("button", { name: "Изтрий", exact: true }).click();
    await job.waitFor({ state: "detached" });
    assert.equal((await ownerPage.request.get(new URL(path, origin).href)).status(), 404);
  } finally {
    await fetch(`${origin}/__robot/member-session?on=0`);
    await other?.close(); await ownerPage.close();
  }
}

async function verifyEnglishNavigation(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "en-US" });
  try {
    await page.goto(`${origin}/?lang=en`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.NovariumLocale.ready);
    await page.locator("#nvRailChat").waitFor({ state: "visible" });
    const labels = await page.locator("#nvRail .nv-rail-main button").evaluateAll((buttons) => buttons.map((button) => ({ text: button.textContent.trim(), aria: button.getAttribute("aria-label") })));
    assert.deepEqual(labels, ["Chat", "My day", "People", "More"].map((label) => ({ text: label, aria: label })));
  } finally { await page.close(); }
}

export async function appV2(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "bg-BG" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    for (const viewport of [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 844 }, { width: 1280, height: 800 }]) await verifyViewport(page, origin, viewport);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  await verifyEnglishNavigation(browser, origin);
  await customerSiteHidesOwnerTools(browser, origin);
  await personalSkillFlow(browser, origin);
}
