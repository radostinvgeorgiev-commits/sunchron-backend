import assert from "node:assert/strict";

// Real main avatar HTML/JS with synthetic SSE chunks only. The visual viewport
// keyboard is simulated; this is not a native iOS/Android device test.
export async function avatarChatMobile(browser, origin) {
  for (const viewport of [
    { width: 320, height: 550 },
    { width: 390, height: 670 },
    { width: 430, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport, locale: "bg-BG", isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
    try {
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.addInitScript(() => {
        const original = window.fetch;
        window.__avatarFixture = [];
        window.fetch = (url, options) => {
          if (String(url).includes("/chat/chat") && options?.method === "POST") {
            const payload = JSON.parse(options.body);
            if (payload.message.startsWith("Тест мобилен аватар")) {
              const entry = { message: payload.message, chunks: 0, done: false };
              window.__avatarFixture.push(entry);
              return Promise.resolve(new Response(new ReadableStream({
                start(controller) {
                  const encoder = new TextEncoder();
                  const timer = setInterval(() => {
                    if (++entry.chunks <= 8) {
                      const token = entry.chunks === 8 ? "\n\nКРАЙ НА ТЕСТОВИЯ ОТГОВОР." : "\n\nАбзац " + entry.chunks + " — " + "синтетичен текст ".repeat(18);
                      controller.enqueue(encoder.encode("event: token\ndata: " + JSON.stringify({ token }) + "\n\n"));
                    } else {
                      clearInterval(timer);
                      entry.done = true;
                      controller.enqueue(encoder.encode('event: done\ndata: {"ok":true,"provider":"gemini","model":"fixture"}\n\n'));
                      controller.close();
                    }
                  }, 150);
                },
              }), { headers: { "Content-Type": "text/event-stream" } }));
            }
          }
          return original(url, options);
        };
      });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 24, left: 0, bottom: 34, right: 0 } }).catch(() => {});
      await page.goto(origin + "/?lang=bg");
      await page.locator("#chatInput").waitFor({ state: "visible" });
      await page.locator("#composerAvatarTaskBtn").waitFor({ state: "visible" });
      await page.waitForFunction(() => window.SynchronChat?.busy() === false);
      const geometry = () => page.evaluate(() => {
        const list = document.querySelector("#chatMessages");
        const composer = document.querySelector("#chat-container .composer-wrap");
        const rail = document.querySelector("#nvRail");
        const last = list.querySelector(".assistant-turn.chat-answer:last-of-type");
        const box = el => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        const controls = ["#attachBtn", "#modelPickerBtn", "#composerPluginsBtn", "#composerAvatarTaskBtn", "#councilModeBtn", "#liveVoiceMenuBtn", "#sendBtn"].map(selector => {
          const el = document.querySelector(selector);
          const r = box(el);
          const hit = document.elementFromPoint(el.getBoundingClientRect().x + r.width / 2, r.top + r.height / 2);
          return { selector, ...r, hit: hit === el || el.contains(hit) };
        });
        return {
          list: box(list), composer: box(composer), rail: box(rail),
          last: last ? box(last) : null,
          spacer: getComputedStyle(list, "::after").content,
          trailing: list.scrollHeight - list.clientHeight - list.scrollTop,
          scrollTop: list.scrollTop, visualBottom: visualViewport.height + visualViewport.offsetTop,
          keyboard: document.body.classList.contains("nv-keyboard-open"), controls,
          active: document.activeElement?.id,
        };
      });
      const checkGeometry = async (label, keyboard, senior = false) => {
        const g = await geometry();
        const why = `${viewport.width}px ${label}: ${JSON.stringify(g)}`;
        assert.equal(g.keyboard, keyboard, why);
        assert.equal(g.spacer, "none", why);
        assert.ok(g.composer.bottom <= g.visualBottom + 2, why);
        assert.ok(g.list.bottom <= g.composer.top + 2, why);
        assert.ok(g.list.height >= 20, why);
        if (!keyboard) {
          assert.ok(g.rail.height > 0 && g.composer.bottom <= g.rail.top + 2, why);
          // 52px compact rail plus simulated device bottom inset.
          if (!senior) assert.ok(g.rail.height <= 86.5, why);
        } else assert.equal(g.rail.height, 0, why);
        for (const control of g.controls) {
          assert.ok(control.height >= 44 && control.width >= 44, why);
          assert.ok(control.bottom <= g.visualBottom + 2, why);
          // With a synthetic offsetTop, Chromium still hit-tests layout
          // coordinates, unlike native iOS; real geometry is asserted above.
          assert.ok(control.hit, why);
        }
        return g;
      };
      await checkGeometry("initial", false);
      const input = page.locator("#chatInput");
      const keyboardHeight = Math.max(300, viewport.height - 250);
      await input.fill("Тест мобилен аватар първи");
      await input.focus();
      // iOS-like visual viewport shrinks independently of layout.
      await page.evaluate(height => {
        Object.defineProperty(visualViewport, "height", { configurable: true, value: height });
        Object.defineProperty(visualViewport, "offsetTop", { configurable: true, value: 12 });
        visualViewport.dispatchEvent(new Event("resize"));
      }, keyboardHeight);
      await page.waitForFunction(() => document.body.classList.contains("nv-keyboard-open"));
      await checkGeometry("iOS-like keyboard", true);
      // The send target must not move away before the click reaches it.
      await page.locator("#sendBtn").click();
      await page.waitForFunction(() => window.__avatarFixture.length === 1 && window.__avatarFixture[0].chunks >= 2);
      await checkGeometry("streaming after Send blur", true);
      await page.waitForFunction(() => document.querySelector("#chatMessages").scrollHeight > document.querySelector("#chatMessages").clientHeight + 200);
      await page.locator("#chatMessages").evaluate(el => { el.scrollTop = 0; });
      await page.waitForTimeout(100);
      await page.waitForFunction(() => window.__avatarFixture[0].done && !window.SynchronChat.busy());
      const reading = await geometry();
      assert.ok(reading.scrollTop <= 4, JSON.stringify(reading));
      assert.notEqual(reading.active, "chatInput", "completion must not reopen mobile keyboard");
      await page.evaluate(() => {
        delete visualViewport.height;
        delete visualViewport.offsetTop;
        document.activeElement?.blur();
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await page.waitForFunction(() => !document.body.classList.contains("nv-keyboard-open"));
      const stillReading = await checkGeometry("dismiss keyboard, reading history", false);
      assert.ok(stillReading.scrollTop <= 4, JSON.stringify(stillReading));
      // User explicitly returns to the end and can see the final reply.
      await page.locator("#chatMessages").evaluate(el => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(100);
      const end = await geometry();
      assert.ok(end.trailing <= 2 && end.last && end.last.bottom > end.list.top && end.last.bottom <= end.list.bottom, JSON.stringify(end));
      await input.fill("Тест мобилен аватар втори");
      await input.focus();
      // Android-like layout viewport itself shrinks while input is focused.
      await page.setViewportSize({ width: viewport.width, height: keyboardHeight });
      await page.waitForFunction(() => document.body.classList.contains("nv-keyboard-open"));
      await checkGeometry("Android-like resized layout viewport", true);
      await input.press("Enter");
      await page.waitForFunction(() => window.__avatarFixture.length === 2 && window.__avatarFixture[1].done && !window.SynchronChat.busy());
      const following = await checkGeometry("follow completed answer with Android-like keyboard", true);
      assert.ok(following.trailing <= 48 && following.last && following.last.bottom > following.list.top, JSON.stringify(following));
      await page.setViewportSize(viewport);
      await page.waitForFunction(() => !document.body.classList.contains("nv-keyboard-open"));
      const final = await checkGeometry("completed answer after keyboard dismiss", false);
      assert.ok(final.trailing <= 48 && final.last && final.last.bottom > final.list.top, JSON.stringify(final));
      assert.equal(await page.locator("#chatMessages").getByText("КРАЙ НА ТЕСТОВИЯ ОТГОВОР.", { exact: true }).count(), 2);
      // Senior targets are never made smaller than 44px.
      await page.evaluate(() => { document.documentElement.dataset.seniorMode = "true"; });
      await checkGeometry("Senior", false, true);
      if (process.env.ROBOT_SHOT_DIR) await page.screenshot({ path: `${process.env.ROBOT_SHOT_DIR}/avatar-chat-mobile-${viewport.width}.png` });
    } finally { await page.close(); }
  }
}
