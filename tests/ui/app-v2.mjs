import assert from "node:assert/strict";

// The v2 shell (public/app-v2.js): on by default, four tabs
// on a phone; "Моят ден", "Хора" and "Още" load only when pressed, "Хора"
// loads public/modules/* per section; and the way back to the classic look.
// On a computer: three columns. The sections at the top of the sidebar, a
// folded "История" that does not cover them, "Моят аватар" above the chat,
// and the right work area for the sections, chat links and agent requests.
async function desktop(page, origin) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${origin}/?ui=v2`, { waitUntil: "domcontentloaded" });
  await page
    .locator("#chatInput")
    .waitFor({ state: "visible", timeout: 10000 });
  const rail = page.locator("#sidebar > .v2-tabbar");
  await rail.waitFor({ state: "visible", timeout: 10000 });
  assert.deepEqual(
    (await rail.locator(".v2-tab").allInnerTexts()).map((text) => text.trim()),
    ["Чат", "Моят ден", "Хора", "Още"],
  );
  assert.equal(await page.locator("body > .v2-tabbar").count(), 0);

  const history = page.locator("[data-v2-history-toggle]");
  assert.equal(await history.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator("#conversationList").isVisible(), false);
  const menuPosition = () => page.locator("#sidebarMore").evaluate((node) => ({
    top: node.offsetTop,
    height: node.offsetHeight,
  }));
  const menuBefore = await menuPosition();
  await history.click();
  assert.equal(await history.getAttribute("aria-expanded"), "true");
  const menuAfter = await page.locator("#sidebarMore").boundingBox();
  assert.ok(menuAfter.height > 0, "the menus disappeared under История");
  await history.click();
  assert.deepEqual(
    await menuPosition(),
    menuBefore,
    "folding История did not give the menus their place back",
  );

  const sidebar = page.locator("#sidebar");
  const groups = sidebar.locator("#sidebarMore");
  const summary = groups.locator("summary").first();
  assert.equal(await groups.evaluate((node) => getComputedStyle(node).flex), "0 0 auto");
  assert.equal(await groups.evaluate((node) => getComputedStyle(node).overflowY), "visible");
  assert.equal((await summary.boundingBox()).height, 36);
  await page.evaluate(() => { document.documentElement.dataset.seniorMode = "true"; });
  assert.ok((await summary.boundingBox()).height >= 56, "Старши режим shrinks sidebar buttons");
  await page.evaluate(() => { delete document.documentElement.dataset.seniorMode; });
  assert.equal(await sidebar.evaluate((node) => getComputedStyle(node, "::-webkit-scrollbar").width), "6px");

  await sidebar.evaluate((node) => { node.scrollTop = 0; });
  const toggle = sidebar.locator("#sidebarRailBtn");
  const chatTab = rail.locator('[data-v2-tab="chat"]');
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  const foldedToggle = await toggle.boundingBox();
  const foldedTab = await chatTab.boundingBox();
  assert.ok(foldedTab.y > foldedToggle.y + foldedToggle.height, "the toggle overlaps Chat");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");

  await page.setViewportSize({ width: 1280, height: 480 });
  const lastSummary = groups.locator("summary").last();
  await lastSummary.click();
  assert.ok(await sidebar.evaluate((node) => node.scrollTop > 0), "the sidebar did not scroll");
  assert.ok(await lastSummary.evaluate((node) => node.parentElement.open));
  await lastSummary.click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await sidebar.evaluate((node) => { node.scrollTop = 0; });

  for (const theme of ["cosmos", "day", "gold", "minimal"]) {
    const colors = await page.evaluate((themeName) => {
      const root = document.documentElement;
      root.dataset.theme = themeName;
      const palette = getComputedStyle(root);
      return [
        ["#sidebar", "--v2-surface"],
        ["#chat-container", "--v2-bg"],
        [".chat-input-area", "--v2-surface"],
        ["#sendBtn", "--v2-accent"],
        ["#workspacePanel", "--v2-bg"],
      ].map(([selector, token]) => {
        const node = document.querySelector(selector);
        const style = getComputedStyle(node);
        return [selector, style.backgroundImage, style.backgroundColor,
          palette.getPropertyValue(token).trim()];
      });
    }, theme);
    for (const [selector, image, color, token] of colors) {
      assert.equal(image, "none", `${theme}: ${selector} has a gradient`);
      const rgb = token.slice(1).match(/../gu).map((part) => parseInt(part, 16)).join(", ");
      assert.equal(color, `rgb(${rgb})`, `${theme}: ${selector} uses the wrong color`);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "cosmos"; });

  const avatar = page.locator("#chat-container [data-v2-avatar]");
  assert.equal(await avatar.isVisible(), true);
  assert.equal((await avatar.innerText()).trim(), "Моят аватар");

  // Моят ден opens on the right, beside the chat, not over it.
  await rail.locator('[data-v2-tab="day"]').click();
  const day = page.locator(
    '#workspacePanel > .v2-panel[aria-label="Моят ден"]',
  );
  await day.locator('[data-v2-day="todos"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator(".v2-sheet[open]").count(), 0);
  const chat = await page.locator("#chat-container").boundingBox();
  const panel = await page.locator("#workspacePanel").boundingBox();
  assert.ok(
    panel.x >= chat.x + chat.width - 1,
    `the panel is not beside the chat: ${JSON.stringify({ chat, panel })}`,
  );
  assert.equal(await page.locator("#chatInput").isVisible(), true);
  const divider = await page.locator("#workspaceDivider").boundingBox();
  await page.mouse.move(divider.x + divider.width / 2, divider.y + 200);
  await page.mouse.down();
  await page.mouse.move(divider.x - 120, divider.y + 200, { steps: 4 });
  await page.mouse.up();
  const wider = await page.locator("#workspacePanel").boundingBox();
  assert.ok(wider.width > panel.width + 60, "the divider did not widen it");

  // Хора replaces it in the same place.
  await rail.locator('[data-v2-tab="people"]').click();
  const people = page.locator('#workspacePanel > .v2-panel[aria-label="Хора"]');
  await people.locator('[data-v2-thread="ana"]').waitFor({ timeout: 10000 });
  assert.equal(await day.isVisible(), false);
  await people.locator(".share-close").click();
  await page.locator("#workspacePanel").waitFor({ state: "hidden" });

  // A link in the chat opens in the internal browser on the right.
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "https://www.wikipedia.org/";
    link.target = "_blank";
    link.textContent = "Уикипедия";
    link.dataset.v2TestLink = "";
    document.getElementById("chatMessages").append(link);
  });
  const popups = [];
  page.on("popup", (popup) => popups.push(popup));
  await page.locator("[data-v2-test-link]").click();
  await page
    .locator("#nvWebPanel")
    .waitFor({ state: "visible", timeout: 5000 });
  assert.ok(
    (await page.locator("#nvWebPanel iframe").getAttribute("src")).includes(
      encodeURIComponent("https://www.wikipedia.org/"),
    ),
  );
  assert.equal(popups.length, 0, "the link left the app");
  await page.locator('#nvWebPanel [data-web="close"]').click();

  // The agent asks; nothing opens until the person agrees.
  const refused = page.evaluate(() =>
    globalThis.NovariumV2.propose({ panel: "day" }),
  );
  const ask = page.locator("[data-v2-propose]");
  await ask.waitFor({ timeout: 5000 });
  assert.ok((await ask.innerText()).includes("Моят ден"));
  assert.equal(await page.locator("#workspacePanel").isVisible(), false);
  await ask.locator('[data-v2-propose-answer="no"]').click();
  assert.equal(await refused, false);
  assert.equal(await page.locator("#workspacePanel").isVisible(), false);

  assert.equal(
    await page.evaluate(() =>
      globalThis.NovariumV2.propose({ url: "http://localhost:8080/" }),
    ),
    false,
    "a local address was offered",
  );
  assert.equal(await ask.count(), 0);

  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent("novarium:agent-open", {
        detail: { url: "https://www.wikipedia.org/", label: "Уикипедия" },
      }),
    ),
  );
  await ask.waitFor({ timeout: 5000 });
  await ask.locator('[data-v2-propose-answer="yes"]').click();
  await page
    .locator("#nvWebPanel")
    .waitFor({ state: "visible", timeout: 5000 });
  await page.locator('#nvWebPanel [data-web="close"]').click();
}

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
  const moduleRequests = [];
  page.on("request", (request) => {
    if (/\/modules\/\w+\.js/u.test(request.url()))
      moduleRequests.push(request.url());
  });
  const answers = {
    "/api/dm": {
      threads: [{ peer: "ana", peerName: "Ана", lastMessage: "Здравей <b>" }],
    },
    "/api/dm/ice-servers": {
      iceServers: [
        { urls: ["stun:stun.example.test"] },
        { urls: ["turn:turn.example.test:443"] },
      ],
    },
    "/api/community": {
      posts: [{ id: "p1", title: "Първа публикация", author: "Мария" }],
    },
    "/api/media": {
      videos: [{ id: "v1", title: "Видео", channelName: "Канал" }],
    },
    "/api/todos": { items: [{ done: false }, { done: false }, { done: true }] },
    "/api/reminders": {
      items: [{ status: "scheduled" }, { status: "delivered" }],
    },
    "/api/routines": { items: [] },
  };
  await page.route(
    /\/api\/(dm|community|media|todos|reminders|routines)(\/ice-servers)?(\?.*)?$/u,
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== "GET" || !answers[path])
        return route.fallback();
      return route.fulfill({ json: answers[path] });
    },
  );
  try {
    await page.goto(`${origin}/?ui=classic`, { waitUntil: "domcontentloaded" });
    await page
      .locator("#chatInput")
      .waitFor({ state: "visible", timeout: 10000 });
    assert.equal(
      await page.locator(".v2-tabbar").count(),
      0,
      "v2 stays on despite ?ui=classic",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.ui),
      undefined,
    );

    await page.evaluate(() => localStorage.removeItem("novariumUi"));
    await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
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

    // Моят ден: the plan, tasks, reminders and routines with real counts.
    await page.locator('[data-v2-tab="day"]').click();
    const day = page.locator('.v2-sheet[open][aria-label="Моят ден"]');
    await day.locator('[data-v2-day="routines"]').waitFor({ timeout: 10000 });
    assert.ok(
      (await day.locator('[data-v2-day="todos"]').innerText()).includes(
        "2 отворени",
      ),
    );
    assert.ok(
      (await day.locator('[data-v2-day="reminders"]').innerText()).includes(
        "1 предстоящо",
      ),
    );
    assert.ok(
      (await day.locator('[data-v2-day="routines"]').innerText()).includes(
        "Нищо за момента",
      ),
    );
    await day.locator(".v2-sheet-close").click();

    // Хора: each section loads its own module from public/modules/ when shown.
    assert.equal(
      moduleRequests.length,
      0,
      "community modules loaded before „Хора“",
    );
    await page.locator('[data-v2-tab="people"]').click();
    const people = page.locator('.v2-sheet[open][aria-label="Хора"]');
    await people.locator('[data-v2-thread="ana"]').waitFor({ timeout: 10000 });
    assert.ok(
      (await people.locator('[data-v2-thread="ana"]').innerText()).includes(
        "Здравей <b>",
      ),
      "the message is not shown as plain text",
    );
    assert.equal(await people.locator('[data-v2-calls="relay"]').count(), 1);
    assert.deepEqual(
      moduleRequests.map((url) => url.match(/modules\/(\w+)\.js/u)[1]).sort(),
      ["calls", "messages"],
    );
    await people.locator('[data-v2-people-tab="wall"]').click();
    await people.locator('[data-v2-post="p1"]').waitFor({ timeout: 10000 });
    assert.ok(
      (await people.locator('[data-v2-post="p1"]').innerText()).includes(
        "Мария",
      ),
    );
    await people.locator('[data-v2-people-tab="channels"]').click();
    await people.locator('[data-v2-video="v1"]').waitFor({ timeout: 10000 });
    assert.equal(moduleRequests.length, 4);
    await people.locator('[data-v2-people-tab="chats"]').click();
    await people.locator('[data-v2-open="dm"]').click();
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

    await desktop(page, origin);
    await page.goto(`${origin}/?ui=classic`, { waitUntil: "domcontentloaded" });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
