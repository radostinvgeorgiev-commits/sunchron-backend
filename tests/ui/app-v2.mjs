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
    assert.deepEqual(await page.locator("#nvRail .nv-rail-main button").evaluateAll((buttons) => buttons.map((button) => button.textContent.trim())), ["Чат", "Проекти", "Моят ден", "Профил"]);
    for (const id of ["#nvRailChat", "#nvRailProjects", "#nvRailDay", "#nvRailPeople", "#nvRailMore", "#nvRailNew", "#nvRailAll", "#nvRailSearch"]) assert.equal(await page.locator(id).isVisible(), true);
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
    assert.equal(await accountMenu.locator("#profileToolsBtn").isVisible(), false);
    assert.equal(await accountMenu.locator("#profileConnectionsBtn").isVisible(), false);
    for (const [label, pathname] of [["Планове", "/plans"], ["Поверителност", "/privacy"]]) {
      const link = accountMenu.getByRole("link", { name: label, exact: true });
      assert.equal(await link.isVisible(), true, `${label}: visible profile link`);
      assert.equal(await link.evaluate((node) => new URL(node.href).pathname), pathname);
    }
    assert.equal(await accountMenu.locator("#sidebarLogoutBtn").isVisible(), true);
    await page.keyboard.press("Escape");
    await accountMenu.waitFor({ state: "hidden", timeout: 5000 });

    const composerIds = await page.locator(".composer-pickers > *").evaluateAll((els) => els.map((el) => el.id || el.className));
    assert.deepEqual(composerIds, ["model-title", "composerPluginsBtn", "composerAvatarTaskBtn", "councilModeBtn"]);
    for (const id of ["composerAvatarBtn", "composerNewChatBtn", "composerHistoryBtn", "composerServicesBtn"]) assert.equal(await page.locator(`#${id}`).count(), 0);
    const orchestra = page.locator("#councilModeBtn");
    await page.locator("#modelPickerBtn").click();
    await page.locator("#modelPickerMenu").getByRole("menuitemradio",{name:"Claude Haiku 5.5",exact:true}).click();
    const model = await page.locator("#modelPickerLabel").innerText();
    assert.match(model,/Claude Haiku/u);
    assert.equal(await orchestra.isVisible(), true);
    assert.equal(await orchestra.locator("span").isVisible(), false);
    assert.equal(await orchestra.getAttribute("aria-label"), "Оркестър: избери AI двигатели");
    assert.equal(await page.locator("#dotBridgePanel").isVisible(),false);
    assert.equal(await page.locator(".composer-wrap #dotBridgePanel").count(),0);
    assert.equal(await orchestra.getAttribute("aria-pressed"), "false");
    let paidRequests = 0;
    const watchRequest = (req) => { if (req.method() === "POST" && new URL(req.url()).pathname === "/chat/chat") paidRequests++; };
    page.on("request", watchRequest);
    await orchestra.click();
    assert.equal(await orchestra.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#councilProviderPicker").isVisible(), true);
    assert.match(await page.locator("#councilProviderPicker").innerText(), /до 6 единици/u);
    assert.equal(await page.locator("#modelPickerLabel").innerText(), model);
    await page.locator("#nvRailDay").click();
    assert.equal(await orchestra.getAttribute("aria-pressed"), "false");
    await page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first().locator(".v2-sheet-close").click();
    assert.equal(paidRequests, 0);
    await orchestra.click();
    await page.locator('input[name="councilProvider"][value="vertex-open"]').check();
    await page.locator("#chatInput").fill("Въпрос за Съвета");
    const outgoing = page.waitForRequest(req => req.method()==="POST" && new URL(req.url()).pathname==="/chat/chat");
    await page.locator("#sendBtn").click();
    const body = (await outgoing).postDataJSON();
    assert.equal(body.council,true);
    assert.ok(body.councilProviders.includes("vertex-open"));
    assert.equal(body.model,"claude-haiku-4-5-20251001");
    assert.equal(paidRequests,1);
    await page.waitForFunction(()=>document.querySelector("#councilModeBtn").getAttribute("aria-pressed")==="false" && document.querySelector("#sendBtn").getAttribute("aria-label")!=="Спри",null,{timeout:10000});
    page.off("request", watchRequest);

    // One Projects entry owns routines, tasks and real run history; the
    // separate My Day view does not load or duplicate that history.
    await page.locator("#nvRailProjects").click();
    const projectsSheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    await projectsSheet.locator("[data-v2-day-runs]").waitFor();
    await projectsSheet.locator('[data-v2-day="routines"]').waitFor();
    assert.equal(await page.locator("#nvRailProjects").count(), 1);
    assert.equal(await projectsSheet.getByRole("button",{name:"Покажи деня ми"}).count(),0);
    await projectsSheet.locator(".v2-sheet-close").click();
    await page.locator("#nvRailDay").click();
    await page.getByRole("button",{name:"Покажи деня ми"}).waitFor();
    assert.equal(await page.locator(".v2-sheet[open] [data-v2-day-runs],.v2-panel:not([hidden]) [data-v2-day-runs]").count(),0);
    await page.locator(".v2-sheet[open],.v2-panel:not([hidden])").first().locator(".v2-sheet-close").click();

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
    assert.equal(await sheet.locator('[data-v2-sheet="trust"]').count(), 0);
    assert.equal(await sheet.locator('[data-v2-sheet="memory"]').count(), 1);
    assert.equal(await sheet.locator('[data-v2-sheet="memory"]').isVisible(), true);
    assert.equal(await sheet.locator('[data-v2-sheet="specialists"]').count(), 0);
    assert.equal(await sheet.locator('[data-v2-sheet="history"]').count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Библиотека", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Търси в интернет", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Пазар и услуги", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Телевизия и Радио", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Канали", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Аватар", exact: true }).count(), 1);
    assert.equal(await sheet.getByRole("button", { name: "Сравни модели", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Генерирай снимка", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Запис от среща", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Каузи (80%)", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Дневна викторина", exact: true }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Добавки", exact: true }).count(), 0);
    const grid = sheet.locator(".v2-more-grid").filter({has: page.getByRole("button",{name:"Аватар",exact:true})});
    assert.equal(await grid.count(), 1);
    const gridLayout = () => grid.evaluate(node => ({columns:getComputedStyle(node).gridTemplateColumns.split(" ").length, buttons:[...node.querySelectorAll("button")].filter(b=>b.getClientRects().length).map(b=>({width:b.getBoundingClientRect().width,height:b.getBoundingClientRect().height,scroll:b.scrollWidth-b.clientWidth}))}));
    const gridLayoutNormal = await gridLayout();
    assert.ok(gridLayoutNormal.columns >= 2, JSON.stringify(gridLayoutNormal));
    assert.ok(gridLayoutNormal.buttons.every(b=>b.height>=48 && b.width>=48 && b.scroll<=1),JSON.stringify(gridLayoutNormal));
    await page.evaluate(() => NovariumTheme.setSeniorMode(true));
    const gridLayoutSenior = await gridLayout();
    assert.ok(gridLayoutSenior.columns>=2 && gridLayoutSenior.buttons.every(b=>b.height>=56 && b.width>=56 && b.scroll<=1), JSON.stringify(gridLayoutSenior));
    await page.evaluate(() => NovariumTheme.setSeniorMode(false));
    assert.equal(await sheet.locator(".v2-theme, [data-v2-senior]").count(), 0);
    for (const label of ["Профил", "Планове", "Поверителност", "Изход", "Услуги", "Моите файлове"]) {
      assert.equal(await sheet.getByRole("button", { name: label, exact: true }).count(), 0, label);
    }
    await sheet.getByRole("button",{name:"Аватар",exact:true}).click();
    for(const label of ["Асистенти","Специалисти","Добавки и плъгини","Настройки на аватара","Каузи (80%)","Дневна викторина"]) await sheet.getByRole("button",{name:label,exact:true}).waitFor({state:"visible"});
    await sheet.getByRole("button",{name:"Специалисти",exact:true}).click();
    await sheet.locator("[data-v2-specialist]").first().waitFor();
    assert.equal(await sheet.locator("[data-v2-personal-skill]").count(),0);
    await sheet.locator(".v2-sheet-close").click();
    await page.locator("#chatInput").clear();
    await page.locator("#nvRailMore").click();
    await sheet.getByRole("button",{name:"Свързани приложения",exact:true}).click();
    await sheet.getByRole("button",{name:"Свързани AI асистенти",exact:true}).waitFor();
    let revoked = 0;
    const fakeConnections = async route => {
      if (route.request().method()==="POST") {
        assert.equal(route.request().postDataJSON().grantId, "synthetic-grant");
        revoked++;
        return route.fulfill({json:{ok:true}});
      }
      return route.fulfill({json:{configured:true,connections:revoked?[]:[{client:"Robot AI",grantId:"synthetic-grant",issuedAt:"2026-12-29T00:00:00Z"}]}});
    };
    await page.route(/\/api\/connections(?:\/revoke)?$/u,fakeConnections);
    await sheet.getByRole("button",{name:"Свързани AI асистенти",exact:true}).click();
    await page.locator(".connection-item").filter({hasText:"Robot AI"}).waitFor();
    page.once("dialog", dialog=>dialog.dismiss());
    await page.locator("[data-revoke-connection]").click();
    assert.equal(revoked,0);
    page.once("dialog", dialog=>dialog.accept());
    await page.locator("[data-revoke-connection]").click();
    await page.locator(".connection-empty").waitFor();
    assert.equal(revoked,1);
    await page.unroute(/\/api\/connections(?:\/revoke)?$/u,fakeConnections);
    await page.locator("#closeDataDrawerBtn").click();
    await page.locator("#nvRailMore").click();
    await sheet.getByRole("button",{name:"Памет",exact:true}).click();
    for(const label of ["Запомнени факти","Библиотека","Предложения за памет","Моите данни и доверие"]) await sheet.getByRole("button",{name:label,exact:true}).waitFor({state:"visible"});
    await sheet.getByRole("button",{name:"Моите данни и доверие",exact:true}).click();
    await sheet.getByRole("button",{name:"Моите данни и управление на профила",exact:true}).click();
    await page.locator("#dataDrawer").waitFor({state:"visible"});
    assert.equal(await page.locator('#dataDrawer a[href="/api/account/export"]').isVisible(),true);
    assert.equal(await page.locator("#accountDeleteConfirm").isVisible(),true);
    await page.locator("#closeDataDrawerBtn").click();
    let probes = 0;
    const observeProbe = req => { if(new URL(req.url()).pathname==="/api/tools/check") probes++; };
    page.on("request",observeProbe);
    await page.locator("#nvRailMore").click();
      await sheet.getByRole("button",{name:"Свързани приложения",exact:true}).click();
      await sheet.getByRole("button",{name:"Инструменти и разрешения",exact:true}).click();
    await page.waitForFunction(() => document.querySelector("[data-tool-card]"), null, { timeout: 8000 });
    assert.equal(probes,0);
    if(await page.locator("[data-confirm-core-probe]").isVisible()){
      page.once("dialog", dialog=>dialog.dismiss());
      await page.locator("[data-confirm-core-probe]").click();
      assert.equal(probes,0);
      page.once("dialog", dialog=>dialog.accept());
      const checked=page.waitForRequest(req=>new URL(req.url()).pathname==="/api/tools/check");
      await page.locator("[data-confirm-core-probe]").click();
      await checked;
      assert.equal(probes,1);
    }
    page.off("request",observeProbe);
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.getElementById("closeDataDrawerBtn")?.click());

    // Profile opens the real menu without instantly closing it on the
    // originating sheet click. Preserve all original account affordances.
    await page.locator("#nvRailMore").click();
    await sheet.getByRole("button", { name: "Настройки на профила", exact: true }).click();
    await accountMenu.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await logoBtn.getAttribute("aria-expanded"), "true");
    for (const id of ["#profileStatusBtn", "#themeSwitcher", "#seniorModeBtn", "#sidebarLogoutBtn"]) {
      assert.equal(await accountMenu.locator(id).isVisible(), true);
    }
    for (const [label, pathname] of [["Планове", "/plans"], ["Поверителност", "/privacy"]]) {
      const link = accountMenu.getByRole("link", { name: label, exact: true });
      assert.equal(await link.isVisible(), true);
      assert.equal(await link.evaluate(node => new URL(node.href).pathname), pathname);
    }
    assert.equal(await accountMenu.locator("#profileToolsBtn").isVisible(), false);
    assert.equal(await accountMenu.locator("#profileConnectionsBtn").isVisible(), false);
    // The themes and Режим за възрастни stay in the NovariumAI menu.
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
    assert.equal(await page.evaluate(() => document.documentElement.dataset.seniorMode), "true");
    if (viewport.width <= 900) {
      const communityTarget = await page.locator("#nvRailPeople").boundingBox();
      assert.ok(communityTarget.width >= 56 && communityTarget.height >= 56, "Senior Community action must provide a 56×56 target");
      assert.ok(communityTarget.x >= 0 && communityTarget.x + communityTarget.width <= viewport.width, "Community target must remain in viewport");
      const headerActions = await page.locator("#nvChatActions").boundingBox();
      const logoBox = await logoBtn.boundingBox();
      assert.ok(logoBox.x + logoBox.width <= headerActions.x && headerActions.x + headerActions.width <= viewport.width, "Senior header actions and logo must fit without overlapping");
    }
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
    // People now opens the real DM pane, never an intermediate preview.
    const unavailablePreview = (route) => route.fulfill({ status: 503, body: "offline" });
    await page.route(/\/api\/(?:dm(?:\/ice-servers)?|community|media)$/u, unavailablePreview);
    await page.locator("#nvRailPeople").click();
    const community = page.locator(".community-dialog");
    await community.locator('[data-pane="chat"]').waitFor({state:"visible"});
    assert.equal(await page.locator("[data-v2-people-direct]").count(),0);
    assert.deepEqual(await community.locator(".community-tab:visible").evaluateAll(nodes=>nodes.map(n=>n.dataset.tab)),["feed","chat","media","market","services"]);
    await community.locator('[data-tab="feed"]').click();
    await community.locator('[data-pane="feed"]').waitFor({state:"visible"});
    await community.locator('[data-tab="chat"]').click();
    await community.locator('[data-pane="chat"]').waitFor({state:"visible"});
    await page.unroute(/\/api\/(?:dm(?:\/ice-servers)?|community|media)$/u, unavailablePreview);
    for(const tab of ["media","market","services"]) {
      await community.locator(`[data-tab="${tab}"]`).click();
      await community.locator(`[data-pane="${tab}"]`).waitFor({state:"visible"});
    }
    await community.locator(".share-close").click();
    await page.locator("#composerPluginsBtn").click();
    await sheet.getByRole("searchbox").fill("lawyer");
    await sheet.locator('[data-v2-specialist-market="lawyer"]').click();
    await page.locator('.community-dialog [data-pane="services"]').waitFor({ state: "visible" });
    assert.deepEqual(await page.locator(".community-dialog .community-tab:visible").evaluateAll(nodes=>nodes.map(n=>n.dataset.tab)),["feed","chat","media","market","services"]);
    await page.locator('.community-dialog [data-tab="market"]').click();
    await page.locator('.community-dialog [data-pane="market"]').waitFor({state:"visible"});
    await page.locator(".community-dialog .share-close").click();

    // The internal browser is launched from the same Services sheet users see,
    // not from the legacy sidebar button (which is hidden in the v2 layout).
    await page.locator("#nvRailMore").click();
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByRole("button", { name: "Браузър", exact: true }).click();
    const browserPanel = page.locator("#nvWebPanel");
    await browserPanel.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await browserPanel.locator('input[name="address"]').isVisible(), true);
    assert.equal(await browserPanel.locator('[data-web="browser"]').isVisible(), false);
    assert.equal(await browserPanel.locator(".nv-web-tabs .nv-web-tab").count(), 1);
    assert.equal(await browserPanel.locator(".nv-web-browser iframe").count(), 0);
    await browserPanel.locator('[data-web="home"]').click();
    assert.equal(await browserPanel.getByRole("button",{name:"Отвори NovariumAI",exact:true}).isVisible(),true);
    // No duplicate Tools handoff from a browser panel bound to an account.
    // The dedicated account menu remains the functional entry to permissions.
    assert.equal(await browserPanel.getByRole("button",{name:"Разрешения на инструментите",exact:true}).count(),0);
    assert.equal(await browserPanel.getByRole("button",{name:"Плъгини",exact:true}).count(),0);
    assert.equal(await browserPanel.locator('[data-web="plugins"]').count(),0);
    await browserPanel.locator('[data-web="close"]').click();
    await browserPanel.waitFor({ state: "hidden", timeout: 5000 });
    let dedicatedToolProbes=0;
    const observeDedicatedProbe=req=>{if(new URL(req.url()).pathname==="/api/tools/check")dedicatedToolProbes++;};
    page.on("request",observeDedicatedProbe);
    try {
      await page.locator("#nvRailMore").click();
      await sheet.getByRole("button",{name:"Свързани приложения",exact:true}).click();
      await sheet.getByRole("button",{name:"Инструменти и разрешения",exact:true}).click();
      await page.locator("#dataDrawer [data-tool-card]").first().waitFor({state:"visible",timeout:8000});
      assert.equal(dedicatedToolProbes,0);
    } finally { page.off("request",observeDedicatedProbe); }
    await page.locator("#closeDataDrawerBtn").click();
    await page.locator("#dataDrawer").waitFor({state:"hidden"});

    await page.evaluate(() => { document.getElementById("projectsMenuBtn").hidden = true; });
    await page.locator("#nvRailProjects").click();
    await sheet.waitFor({ timeout: 5000 });
    assert.equal(await sheet.getByRole("button", { name: "Работа и контролен център", exact: true }).isVisible(), false);
    assert.equal(await sheet.getByRole("button", { name: "Управлявай проектите", exact: true }).isVisible(), false);
    assert.equal(await page.locator("#nvRailControl").count(), 0);
    await sheet.locator(".v2-sheet-close").click();

    await page.evaluate(() => { document.getElementById("projectsMenuBtn").hidden = false; });
    await page.locator("#nvRailProjects").click();
    await sheet.getByRole("button", { name: "Работа и контролен център", exact: true }).click();
    const controlPanel = sheet.getByRole("button", { name: "Разширен контролен панел", exact: true });
    await controlPanel.waitFor({state: "visible"});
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
    await sheet.locator('[data-v2-sheet="memory"]').waitFor({ timeout: 5000 });
    for (const name of ["Контролен панел", "Проекти", "Код", "Работен център", "Активност"]) {
      assert.equal(await sheet.getByRole("button", { name, exact: true }).count(), 0, name);
    }
    // The customer's own services are all there.
    assert.equal(await sheet.locator('[data-v2-sheet="search"]').count(), 0);
    assert.equal(await page.locator(".nv-rail-owner").isVisible(), false);
    await sheet.getByRole("button",{name:"Браузър",exact:true}).click();
    await page.locator("#nvWebPanel").waitFor({state:"visible"});
    await page.locator('#nvWebPanel [data-web="home"]').click();
    assert.equal(await page.locator("#nvWebPanel [data-web-terminal]").isVisible(), false);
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
    await ownerPage.locator("#nvRailMore").click();
    const sheet = ownerPage.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    await sheet.getByRole("button",{name:"Аватар",exact:true}).click();
    await sheet.getByRole("button",{name:"Асистенти",exact:true}).click();
    await sheet.locator("[data-v2-dot-slot] #dotBridgePanel").waitFor({state:"visible"});
    assert.equal(await ownerPage.locator(".composer-wrap #dotBridgePanel").count(),0);
    // Catalog starts as catalog. Special Claude work is available from the
    // real skills chooser after explicit consent, never as the default tab.
    await sheet.locator(".v2-sheet-close").click();
    await ownerPage.locator("#nvRailMore").click();
    await sheet.getByRole("button",{name:"Аватар",exact:true}).click();
    await sheet.getByRole("button",{name:"Добавки и плъгини",exact:true}).click();
    const addon = ownerPage.locator(".addon-dialog");
    await addon.locator('[data-pane="store"]').waitFor({state:"visible"});
    assert.equal(await addon.locator('[data-tab="claude"]').isVisible(),false);
    assert.equal(await addon.locator('[data-pane="claude"]').isVisible(),false);
    await addon.locator(".share-close").click();
    await ownerPage.locator("#composerAvatarTaskBtn").click();
    await sheet.getByRole("button",{name:"Специална задача с Claude · 10 единици",exact:true}).click();
    const special = addon.locator('[data-pane="claude"]');
    await special.waitFor({state:"visible"});
    await special.locator('[name="task"]').fill("Тестова задача без плащане");
    let paid = 0;
    const track = req=>{if(req.method()==="POST" && new URL(req.url()).pathname==="/api/claude-work") paid++;};
    ownerPage.on("request",track);
    ownerPage.once("dialog",dialog=>dialog.dismiss());
    await special.locator(".claude-work-run").click();
    assert.equal(paid,0);
    assert.equal(await special.locator('[name="task"]').inputValue(),"Тестова задача без плащане");
    ownerPage.once("dialog",dialog=>dialog.accept());
    const posted = ownerPage.waitForRequest(req=>req.method()==="POST" && new URL(req.url()).pathname==="/api/claude-work");
    await special.locator(".claude-work-run").click();
    assert.equal((await posted).postDataJSON().task,"Тестова задача без плащане");
    await special.locator(".claude-work-output").waitFor({state:"visible"});
    assert.equal(paid,1);
    ownerPage.off("request",track);
    await addon.locator(".share-close").click();
    await ownerPage.locator("#nvRailMore").click();
    await sheet.getByRole("button",{name:"Аватар",exact:true}).click();
    await sheet.getByRole("button",{name:"Асистенти",exact:true}).click();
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
    await other.locator("#nvRailMore").click();
    const memberSheet=other.locator(".v2-sheet[open],.v2-panel:not([hidden])").first();
    await memberSheet.getByRole("button",{name:"Аватар",exact:true}).click();
    await memberSheet.getByRole("button",{name:"Асистенти",exact:true}).click();
    await memberSheet.locator("[data-v2-personal-skill]").first().waitFor();
    assert.equal(await other.locator("#dotBridgePanel").isVisible(),false);
    await memberSheet.locator(".v2-sheet-close").click();
    await other.locator("#nvRailProjects").click();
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
    assert.deepEqual(labels, ["Chat", "Projects", "My day", "Account"].map((label) => ({ text: label, aria: label })));
    // Lazy modules are created after the document translation completes:
    // their headings, accessible names and controls must opt in explicitly.
    await page.locator("#nvRailProjects").click();
    const projects = page.getByRole("dialog", { name: "Projects", exact: true });
    await projects.getByRole("heading", { name: "Projects and tasks" }).waitFor();
    await projects.getByRole("button", { name: /Personal checklist/u }).waitFor();
    await projects.getByRole("button", { name: /Routines/u }).waitFor();
    await projects.getByRole("heading", { name: "Avatar AI tasks" }).waitFor();
    const ownerAllowed = await page.evaluate(() => document.body.dataset.userRole === "owner" && !document.getElementById("projectsMenuBtn").hidden);
    assert.equal(await projects.getByRole("button", { name: "Manage projects", exact: true }).isVisible(), ownerAllowed);
    assert.equal(await projects.getByRole("button", { name: "Work and control center", exact: true }).isVisible(), ownerAllowed);
    if (ownerAllowed) {
      await projects.getByRole("button", { name: "Work and control center", exact: true }).click();
      const control = page.getByRole("dialog", { name: "Control center", exact: true });
      await control.getByRole("button", { name: "Work center", exact: true }).waitFor();
      await control.getByRole("button", { name: "Close", exact: true }).click();
    } else await projects.getByRole("button", { name: "Close", exact: true }).click();
    await page.locator("#nvRailDay").click();
    const day = page.getByRole("dialog", { name: "My day", exact: true });
    await day.getByRole("button", { name: "Show my day", exact: true }).waitFor();
    await day.getByRole("button", { name: "My week", exact: true }).waitFor();
    await day.getByRole("button", { name: "Calendar", exact: true }).click();
    await page.locator("#dataDrawer").waitFor({ state: "visible" });
    await page.locator("#closeDataDrawerBtn").click();
    await page.locator("#nvRailMore").click();
    const profile = page.getByRole("dialog", { name: "Account", exact: true });
    await profile.getByRole("heading", { name: "Avatar and settings" }).waitFor();
    await profile.getByRole("button", { name: "Account settings", exact: true }).waitFor();
    await profile.getByRole("button", { name: "Connected apps", exact: true }).click();
    const connected = page.getByRole("dialog", { name: "Connected apps", exact: true });
    await connected.getByRole("heading", { name: "Connections and permissions" }).waitFor();
    await connected.getByRole("button", { name: "Tools and permissions", exact: true }).waitFor();
    await connected.getByRole("button", { name: "Connected AI assistants", exact: true }).waitFor();
    await connected.getByRole("button", { name: "Close", exact: true }).click();
    // Exact English navigation command is local, not a provider request.
    const chatPosts = [];
    const onChat = req => { if (req.method() === "POST" && new URL(req.url()).pathname === "/chat/chat") chatPosts.push(req.url()); };
    page.on("request", onChat);
    await page.locator("#chatInput").fill("Open projects");
    await page.locator("#sendBtn").click();
    await projects.getByRole("heading", { name: "Projects and tasks" }).waitFor();
    await projects.getByRole("button", { name: "Close", exact: true }).click();
    await page.locator("#chatInput").fill("Open connected apps");
    await page.locator("#sendBtn").click();
    await connected.getByRole("heading", { name: "Connections and permissions" }).waitFor();
    assert.deepEqual(chatPosts, []);
    page.off("request", onChat);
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
