import assert from "node:assert/strict";

// The v2 shell (public/app-v2.js): off by default, on with ?ui=v2, four tabs
// on a phone; "Моят ден", "Хора" and "Още" load only when pressed, "Хора"
// loads public/modules/* per section; and the way back to the classic look.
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
