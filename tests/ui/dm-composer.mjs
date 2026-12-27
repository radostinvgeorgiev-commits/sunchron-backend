import assert from "node:assert/strict";

// The composer must be visible *before* Playwright scrolls a locator into
// view. The old mounted shell was 100dvh and the form below the bottom rail.
export async function dmComposer(browser, origin) {
  for (const viewport of [
    { width: 320, height: 550 },
    { width: 390, height: 670 },
    { width: 430, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    const phone = viewport.width < 900;
    const page = await browser.newPage({
      viewport, locale: "bg-BG",
      ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
    });
    try {
      // Model the safe area when supported by the Chromium used in CI.
      // No claim that this is a native iOS WebKit keyboard/device test.
      if (phone) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setSafeAreaInsetsOverride", {
          insets: { top: 24, left: 0, bottom: 34, right: 0 },
        }).catch(() => {});
      }
      const makeMessage = (id, body) => ({
        id, body, isMine: true, createdAt: "2026-12-27T18:13:00Z",
      });
      const invites = [
        makeMessage("audio", "Аудио разговор nvcall://callaudio?video=0"),
        makeMessage("video", "Видео разговор nvcall://callvideo?video=1"),
      ];
      let messages = [...invites];
      const sent = [];
      await page.route("**/api/dm**", async (route) => {
        const req = route.request(), path = new URL(req.url()).pathname;
        if (path === "/api/dm/people") return route.fulfill({ json: { people: [{ id: "peer", name: "Тестов получател" }] } });
        if (path === "/api/dm/peer") return route.fulfill({ json: { messages } });
        if (path === "/api/dm" && req.method() === "POST") {
          const body = req.postDataJSON();
          sent.push(body);
          messages.push(makeMessage("sent", body.body));
          return route.fulfill({ json: { message: messages.at(-1) } });
        }
        return route.fulfill({ json: { threads: [], iceServers: [] } });
      });

      await page.goto(origin + "/?lang=bg");
      await page.locator("#nvRailPeople").click();
      await page.locator('.community-dialog [data-pane="chat"]').waitFor({state:"visible"});
      const peer = page.locator(".dm-people button").first();
      await peer.click();
      await page.locator(".dm-call-link").first().waitFor();
      const checkGeometry = async (label, keyboard = false) => {
        const bounds = await page.evaluate(() => {
          const box = (selector) => document.querySelector(selector).getBoundingClientRect();
          const input = document.querySelector('.dm-composer [name="body"]');
          const send = document.querySelector(".dm-send");
          const visibleAtCenter = (el) => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return top === el || el.contains(top);
          };
          const rail = document.querySelector("#nvRail");
          const railVisible = rail.getBoundingClientRect().height > 0;
          return {
            formTop: box(".dm-composer").top, formBottom: box(".dm-composer").bottom,
            inputTop: box('.dm-composer [name="body"]').top,
            inputBottom: box('.dm-composer [name="body"]').bottom,
            sendBottom: box(".dm-send").bottom,
            panelBottom: box("#workspacePanel").bottom,
            roomBottom: box(".dm-room-view").bottom,
            messagesBottom: box(".dm-messages").bottom,
            railTop: railVisible ? rail.getBoundingClientRect().top : null,
            railVisible, inputHit: visibleAtCenter(input), sendHit: visibleAtCenter(send),
            visualBottom: window.visualViewport.height + window.visualViewport.offsetTop,
            keyboard: document.body.classList.contains("nv-keyboard-open"),
          };
        });
        const context = `${viewport.width}px ${label}: ${JSON.stringify(bounds)}`;
        assert.equal(bounds.keyboard, keyboard, context);
        assert.equal(bounds.railVisible, !keyboard, context);
        assert.ok(bounds.formBottom <= Math.min(bounds.panelBottom, bounds.visualBottom) + 1, context);
        assert.ok(bounds.railTop === null || !phone || bounds.formBottom <= bounds.railTop + 1, context);
        assert.ok(bounds.formTop >= bounds.messagesBottom - 1, context);
        assert.ok(bounds.inputTop >= bounds.formTop && bounds.inputBottom <= bounds.formBottom && bounds.sendBottom <= bounds.formBottom, context);
        assert.ok(bounds.inputHit && bounds.sendHit, context);
      };
      await checkGeometry("two audio/video invites");

      // Toggle the exact mobile Chat/Panel switch shown in the report.
      if (phone && await page.locator('.mobile-pane-switch [data-mobile-pane="chat"]').isVisible()) {
        await page.locator('.mobile-pane-switch [data-mobile-pane="chat"]').click();
        await page.locator('.mobile-pane-switch [data-mobile-pane="panel"]').click();
        await checkGeometry("return to panel");
      }
      messages = Array.from({ length: 60 }, (_, i) => makeMessage("long-" + i, "Дълга история " + i + " " + "съобщение ".repeat(9))).concat(invites);
      if (await page.locator(".dm-back-btn").isVisible()) await page.locator(".dm-back-btn").click();
      else {
        // Full-width split can keep the directory visible beside the room.
        await page.locator('[data-tab="feed"]').click();
        await page.locator('[data-tab="chat"]').click();
      }
      await peer.click();
      await page.locator(".dm-message").first().waitFor();
      await page.waitForFunction(() => document.querySelectorAll(".dm-message").length >= 62);
      assert.equal(await page.locator(".dm-messages").evaluate((el) => el.scrollHeight > el.clientHeight), true);
      await page.locator(".dm-messages").evaluate((el) => { el.scrollTop = 0; });
      await checkGeometry("long history scrolled to top");

      const input = page.locator('.dm-composer [name="body"]');
      await input.click();
      if (phone) {
        // Safari's keyboard can shrink only visualViewport, leaving dvh
        // unchanged. Simulate that event without changing the layout viewport.
        await page.evaluate(() => {
          Object.defineProperty(window.visualViewport, "height", { configurable: true, value: Math.max(300, window.innerHeight - 250) });
          window.visualViewport.dispatchEvent(new Event("resize"));
        });
        await page.waitForFunction(() => document.body.classList.contains("nv-keyboard-open"));
        await checkGeometry("visual viewport keyboard", true);
      }
      await input.fill("Тест без външно изпращане");
      await page.locator(".dm-send").click();
      await page.locator(".dm-bubble").getByText("Тест без външно изпращане", { exact: true }).waitFor();
      assert.equal(sent.length, 1);
      assert.equal(sent[0].to, "peer");
      assert.equal(sent[0].body, "Тест без външно изпращане");
      if (phone) {
        await page.evaluate(() => {
          delete window.visualViewport.height;
          document.activeElement?.blur();
          window.visualViewport.dispatchEvent(new Event("resize"));
        });
        await page.waitForFunction(() => !document.body.classList.contains("nv-keyboard-open"));
      }
      await checkGeometry("after send and keyboard dismissal");
      if (process.env.ROBOT_SHOT_DIR) await page.screenshot({ path: `${process.env.ROBOT_SHOT_DIR}/dm-compose-${viewport.width}.png` });
    } finally { await page.close(); }
  }
}
