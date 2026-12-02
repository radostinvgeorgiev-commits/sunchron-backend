import assert from "node:assert/strict";

export async function webPanel(browser, origin, viewport) {
  const page = await browser.newPage({ viewport, locale: "bg-BG" });
  try {
    await page.route("**/api/task-runs?limit=10", (route) =>
      route.fulfill({ json: { items: [{ title: "Тестова фонова задача", status: "running" }] } }));
    await page.route("**/api/knowledge-files", (route) =>
      route.fulfill({ json: { files: [{ name: "тестов документ.txt" }] } }));
    let firstLoads = 0;
    await page.route("https://example.org/", (route) => {
      firstLoads += 1;
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>Тестов външен сайт</h1>" });
    });
    await page.route("https://www.iana.org/", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>Втори тестов сайт</h1>" }));
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    const trigger = page.locator("#webPanelBtn");
    const openBrowser = async () => {
      const sidebar = page.locator("#sidebar");
      const mobile = page.locator("#mobileMenuBtn");
      if (await mobile.isVisible() && !(await sidebar.evaluate((node) => node.classList.contains("mobile-visible")))) await mobile.click();
      const group = page.locator("#module-browser-links");
      if (!(await group.evaluate((node) => node.open))) await group.locator(":scope > summary").click();
      await trigger.click();
    };

    const compose = page.locator("#chatInput");
    await compose.fill("Незавършена чернова в чата");
    await openBrowser();
    const panel = page.locator("#nvWebPanel");
    const address = panel.locator('input[name="address"]');
    const home = panel.locator('[data-web="home"]');
    await address.waitFor();
    if (viewport.width <= 653) {
      const panelSwitch = page.locator('.mobile-pane-switch [data-mobile-pane="panel"]');
      const chatSwitch = page.locator('.mobile-pane-switch [data-mobile-pane="chat"]');
      assert.equal(await panelSwitch.getAttribute("aria-pressed"), "true");
      assert.equal(await panel.isVisible(), true);
      await chatSwitch.click();
      assert.equal(await compose.isVisible(), true);
      assert.equal(await compose.inputValue(), "Незавършена чернова в чата");
      await panelSwitch.click();
      assert.equal(await panel.isVisible(), true);
    } else {
      const left = await compose.boundingBox();
      const right = await panel.boundingBox();
      assert.ok(left.x + left.width <= right.x + 1, JSON.stringify({ left, right }));
    }
    assert.equal(await compose.inputValue(), "Незавършена чернова в чата");
    if (viewport.width <= 653) await page.locator('.mobile-pane-switch [data-mobile-pane="chat"]').click();
    await compose.click();
    if (viewport.width <= 653) await page.locator('.mobile-pane-switch [data-mobile-pane="panel"]').click();
    for (const id of ["file", "browser", "plugins", "tasks", "uploads"]) {
      assert.equal(await panel.locator(`[data-web="${id}"]`).isVisible(), true);
    }
    const terminal = panel.locator("[data-web-terminal]");
    assert.equal(await terminal.isVisible(), true);
    assert.equal(await terminal.getAttribute("href"), "https://shell.cloud.google.com/");
    assert.equal(await terminal.getAttribute("target"), "_blank");
    assert.equal(await terminal.getAttribute("rel"), "noopener noreferrer");
    await panel.locator('[data-web="close"]').click();
    await page.evaluate(() => { document.body.dataset.userRole = "member"; });
    await openBrowser();
    assert.equal(await terminal.isVisible(), false);
    await panel.locator('[data-web="browser"]').click();
    const gateway = panel.frameLocator(".nv-web-browser iframe:not([hidden])");
    assert.equal(await gateway.locator("#nvWebContent").getAttribute("sandbox"), "");
    await address.fill("javascript:alert(1)");
    await address.press("Enter");
    assert.match(await panel.locator(".nv-web-note").textContent(), /HTTPS/);
    await address.fill("example.org");
    await address.press("Enter");
    await gateway.frameLocator("#nvWebContent").getByRole("heading", { name: "Тестов външен сайт" }).waitFor();
    assert.equal(await gateway.locator("#nvWebContent").getAttribute("sandbox"), "allow-scripts");
    assert.equal(await panel.locator(".nv-web-external").getAttribute("href"), "https://example.org/");
    await panel.locator('[data-web="new-tab"]').click();
    assert.equal(await address.inputValue(), "");
    await address.fill("www.iana.org");
    await address.press("Enter");
    await gateway.frameLocator("#nvWebContent").getByRole("heading", { name: "Втори тестов сайт" }).waitFor();
    assert.equal(await panel.locator('[data-web="back"]').isDisabled(), true);
    const tabs = panel.locator(".nv-web-tabs");
    await tabs.getByRole("button", { name: "example.org", exact: true }).click();
    await gateway.frameLocator("#nvWebContent").getByRole("heading", { name: "Тестов външен сайт" }).waitFor();
    assert.equal(await address.inputValue(), "https://example.org/");
    assert.equal(firstLoads, 1);
    await tabs.locator(".nv-web-tab-close").nth(1).click();
    assert.equal(await panel.locator(".nv-web-browser iframe").count(), 1);
    assert.equal(await tabs.locator(".nv-web-tab").count(), 1);
    await panel.locator('[data-web="back"]').click();
    assert.equal(await address.inputValue(), `${origin}/`);
    await home.click();
    await panel.locator(".nv-web-file").setInputFiles({
      name: "тест.txt", mimeType: "text/plain", buffer: Buffer.from("<b>Само текст</b>"),
    });
    await panel.locator("pre").getByText("<b>Само текст</b>", { exact: true }).waitFor();
    await home.click();
    assert.equal(await panel.locator('[data-web="question"], .nv-web-question').count(), 0);
    await panel.locator('[data-web="tasks"]').click();
    await panel.getByText("Тестова фонова задача", { exact: false }).waitFor();
    await home.click();
    await panel.locator('[data-web="uploads"]').click();
    await panel.getByText("тестов документ.txt").waitFor();
    assert.equal(await panel.locator(".nv-web-browser iframe").count(), 1);
    for (let index = 1; index < 8; index++) await panel.locator('[data-web="new-tab"]').click();
    assert.equal(await panel.locator(".nv-web-tab").count(), 8);
    assert.equal(await panel.locator('[data-web="new-tab"]').isDisabled(), true);
    await tabs.locator(".nv-web-tab-close").last().click();
    assert.equal(await tabs.locator(".nv-web-tab").count(), 7);
    assert.equal(await tabs.locator('button[aria-pressed="true"]').count(), 1);
    assert.equal(await panel.locator('[data-web="new-tab"]').isEnabled(), true);
    await panel.locator('[data-web="close"]').click();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await panel.locator(".nv-web-browser iframe").count(), 0);
    assert.equal(await compose.inputValue(), "Незавършена чернова в чата");
    await openBrowser();
    await panel.locator('[data-web="plugins"]').click();
    await page.locator("#dataDrawer").waitFor();
    await page.locator("#closeDataDrawerBtn").click();
    assert.equal(await panel.isVisible(), false);

    await page.goto(new URL("/?avatar-preview=1", origin).href, { waitUntil: "domcontentloaded" });
    await page.locator("#modelPickerBtn").waitFor({ state: "visible" });
    await page.locator(".avatar-composer-label").waitFor({ state: "visible" });
    await openBrowser();
    assert.equal(await panel.locator('[data-web="question"], .nv-web-question').count(), 0);
    assert.equal(await panel.locator('[data-web="tasks"]').count(), 1);
  } finally { await page.close(); }
}
