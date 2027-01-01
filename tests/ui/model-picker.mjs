import assert from "node:assert/strict";
import { CHAT_MODEL_CHOICES, WORK_MODEL_CHOICES } from "../../src/services/workModeService.js";

// Real public composer, real production catalog (configured flags synthetic),
// no provider calls. The keyboard offset/insets are emulated, not native iOS.
export async function modelPicker(browser, origin, requests) {
  // Password authentication stays on this document. The pre-login model GET
  // returns 401; delay the old Work GET to verify it cannot overwrite the new
  // catalog. A saved existing browser preference is not reset by sign-in.
  const login = await browser.newPage({ viewport: { width:390, height:670 }, locale:"bg-BG" });
  try {
    let authenticated = false, rejected = 0, releaseOld, staleDelivered = false;
    const stale = new Promise(resolve => { releaseOld = resolve; });
    const fixture = items => ({ items: items.map(choice => ({ ...choice, available:true })) });
    const authSession = { configured:true, registrationEnabled:true, authProvider:"identity-platform", googleSignIn:false };
    let modelPosts = 0;
    login.on("request", req => { if (req.method() === "POST" && /^\/chat\/(chat|compare|search)$/.test(new URL(req.url()).pathname)) modelPosts += 1; });
    await login.addInitScript(() => localStorage.setItem("novariumChatModel", "claude"));
    await login.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await login.route("**/api/auth/session", route => route.fulfill({ json:{...authSession, authenticated, ...(authenticated ? {user:{id:"fixture-login",email:"fixture@example.test",displayName:"Fixture",role:"owner"}} : {})} }));
    await login.route("**/api/auth/login", route => { authenticated = true; return route.fulfill({ json:{ok:true} }); });
    await login.route("**/chat/models", route => {
      if (!authenticated) { rejected += 1; return route.fulfill({status:401, json:{error:"Sign in"}}); }
      return route.fulfill({json:fixture(CHAT_MODEL_CHOICES)});
    });
    await login.route("**/chat/work-models", async route => {
      if (!authenticated) { await stale; await route.fulfill({json:fixture([{id:"stale",label:"Old anonymous catalog"}])}); staleDelivered = true; return; }
      return route.fulfill({json:fixture(WORK_MODEL_CHOICES)});
    });
    await login.goto(origin + "/?lang=bg", {waitUntil:"domcontentloaded"});
    await login.locator('[data-open-auth="signin"]').click();
    await login.locator("#loginEmail").waitFor({state:"visible"});
    assert.equal(rejected, 1);
    await login.locator("#loginEmail").fill("fixture@example.test");
    await login.locator("#loginPassword").fill("synthetic-password");
    await login.locator("#loginBtn").click();
    await login.locator("#modelPickerBtn").waitFor({state:"visible"});
    await login.waitForFunction(() => window.SynchronUi?.chatModels().length === 10);
    releaseOld();
    await login.locator("#modelPickerBtn").click();
    const menu = login.locator("#modelPickerMenu");
    assert.equal(await menu.getByRole("menuitemradio").filter({hasText:"Claude Sonnet 5.5"}).getAttribute("aria-checked"), "true");
    await menu.getByRole("menuitemradio").filter({hasText:"Автоматичен"}).click();
    assert.equal(await login.evaluate(() => localStorage.getItem("novariumChatModel")), "auto");
    // Wait for the delayed response, then verify the real owner Work-mode
    // menu has its fresh catalog rather than the old anonymous data.
    for (let i=0; i<20 && !staleDelivered; i++) await login.waitForTimeout(50);
    assert.equal(staleDelivered, true);
    await login.locator("#nvRailProjects").click();
    const more = login.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
    await more.getByRole("button", {name:"Работа и контролен център", exact:true}).click();
    await more.getByRole("button", {name:"Работа / Чат", exact:true}).click();
    await login.waitForFunction(() => document.body.dataset.interactionMode === "work");
    await login.locator("#modelPickerBtn").click();
    assert.equal(await menu.getByRole("menuitemradio").filter({hasText:"Old anonymous catalog"}).count(),0);
    assert.ok(await menu.getByRole("menuitemradio").filter({hasText:"Vertex Gemini"}).isVisible());
    assert.equal(modelPosts, 0);
  } finally { await login.close(); }

  for (const viewport of [{ width: 320, height: 550 }, { width: 390, height: 670 }, { width: 1280, height: 800 }]) {
    const mobile = viewport.width < 761;
    const page = await browser.newPage({ viewport, locale: "bg-BG", isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 3 : 1 });
    try {
      const modelCalls = [];
      page.on("request", req => { if (req.method() === "POST" && /^\/chat\/(chat|compare|search)$/.test(new URL(req.url()).pathname)) modelCalls.push(req.url()); });
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.route("**/chat/models", route => route.fulfill({ json: { items: CHAT_MODEL_CHOICES.map(choice => ({ ...choice, available: choice.id !== "grok" })) } }));
      if (mobile) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 24, left: 0, bottom: 34, right: 0 } }).catch(() => {});
      }
      await page.goto(origin + "/?lang=bg");
      await page.waitForFunction(() => window.SynchronUi?.chatModels().length === 10 && window.SynchronChat?.busy() === false);
      const picker = page.locator("#modelPickerBtn");
      const menu = page.locator("#modelPickerMenu");
      const option = name => menu.getByRole("menuitemradio").filter({ hasText: name });
      const auto = option("Автоматичен");
      const model = option("DeepSeek V4.1 Flash");
      const send = async (value, expected) => {
        const start = requests.length;
        await page.locator("#chatInput").fill(value);
        await page.locator("#sendBtn").click();
        await page.waitForFunction(() => window.SynchronChat?.busy() === false);
        assert.equal(requests.length, start + 1);
        assert.equal(requests.at(-1).message, value);
        assert.equal(requests.at(-1).model, expected);
        assert.equal(requests.at(-1).council, false);
      };
      const geometry = async (why) => {
        const g = await menu.evaluate(el => {
          const box = e => { const r = e.getBoundingClientRect(); return { top:r.top, bottom:r.bottom, left:r.left, right:r.right, width:r.width, height:r.height }; };
          const rect = box(el), anchor = box(document.getElementById("modelPickerBtn"));
          const header = box(document.getElementById("brandAccountBar"));
          const style = getComputedStyle(el);
          const by = (side) => Number.parseFloat(style.getPropertyValue(`--model-safe-${side}`)) || 0;
          const v = visualViewport;
          return { rect, anchor, header, top: v.offsetTop + by("top"), bottom: v.offsetTop + v.height - by("bottom"), left: v.offsetLeft + by("left"), right:v.offsetLeft + v.width - by("right"), scroll: el.scrollHeight > el.clientHeight, rows: [...el.querySelectorAll("button")].map(e=>box(e).height), hit: el.contains(document.elementFromPoint(rect.left+rect.width/2, rect.top+Math.min(35,rect.height/2))) };
        });
        assert.ok(g.rect.top >= Math.max(g.top,g.header.bottom)-1 && g.rect.bottom <= g.bottom + 1 && g.rect.left >= g.left -1 && g.rect.right <= g.right +1, `${viewport.width} ${why}: ${JSON.stringify(g)}`);
        assert.ok(g.rect.height >= 44 && g.rows.every(h => h >= 44) && g.hit, `${viewport.width} ${why}: ${JSON.stringify(g)}`);
        return g;
      };
      await picker.click();
      assert.equal(await auto.getAttribute("aria-checked"), "true");
      assert.match(await auto.innerText(), /Основен модел на сайта/);
      assert.equal(await option("Grok 4.5").isDisabled(), true);
      await geometry("default");
      await model.click();
      assert.equal(await page.evaluate(() => localStorage.getItem("novariumChatModel")), "vertex-deepseek-v4.1-flash");
      assert.equal(modelCalls.length, 0, "opening/choosing a model must not trigger provider requests");
      await send("Тест избран модел", "vertex-deepseek-v4.1-flash");
      await picker.click();
      await auto.click();
      assert.equal(await page.evaluate(() => localStorage.getItem("novariumChatModel")), "auto");
      assert.equal(modelCalls.length, 1, "switching to Auto must not trigger a request");
      await send("Тест автоматичен модел", "auto");
      await page.reload();
      await page.waitForFunction(() => window.SynchronUi?.chatModels().length === 10 && window.SynchronChat?.busy() === false);
      await picker.click();
      assert.equal(await auto.getAttribute("aria-checked"), "true");
      await page.keyboard.press("End");
      assert.equal(await model.evaluate(el => el === document.activeElement), true);
      await page.keyboard.press("Home");
      assert.equal(await auto.evaluate(el => el === document.activeElement), true);
      await page.keyboard.press("Escape");
      assert.equal(await menu.isHidden(), true);
      assert.equal(await picker.evaluate(el => el === document.activeElement), true);
      await page.evaluate(() => NovariumTheme.setSeniorMode(true));
      await picker.click();
      const senior = await geometry("Senior");
      if (mobile) assert.ok(senior.scroll, "long menu scrolls instead of covering header");
      await model.click();
      assert.equal(await page.evaluate(() => localStorage.getItem("novariumChatModel")), "vertex-deepseek-v4.1-flash");
      if (mobile) {
        await page.locator("#chatInput").focus();
        await page.evaluate(height => {
          Object.defineProperty(visualViewport, "height", { configurable:true,value:height });
          Object.defineProperty(visualViewport, "offsetTop", { configurable:true,value:12 });
          visualViewport.dispatchEvent(new Event("resize"));
        }, Math.max(300,viewport.height-200));
        await page.waitForFunction(() => document.body.classList.contains("nv-keyboard-open"));
        await picker.click();
        const keyboard = await geometry("Senior with keyboard");
        assert.ok(keyboard.scroll);
        await auto.click();
        assert.equal(await page.evaluate(() => localStorage.getItem("novariumChatModel")), "auto");
      }
      assert.equal(modelCalls.length, 2, "only the two explicit Send actions call chat");
    } finally { await page.close(); }
  }
}
