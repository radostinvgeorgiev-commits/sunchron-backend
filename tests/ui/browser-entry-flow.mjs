// The visible v2 browser entry. No chat submit, provider call or terminal action.
import assert from "node:assert/strict";

export const BROWSER_FIXTURE_URL = "https://novariumai.com/";

export async function visibleBrowserEntry(
  page,
  { role, fixture = false } = {},
) {
  const panel = page.locator("#nvWebPanel");
  const compose = page.locator("#chatInput");
  const panelSwitch = page.locator(
    '.mobile-pane-switch [data-mobile-pane="panel"]',
  );
  const chatSwitch = page.locator(
    '.mobile-pane-switch [data-mobile-pane="chat"]',
  );
  const mobile = await page.evaluate(() => innerWidth <= 653);
  const identity = await page.locator("body").getAttribute("data-user-role");
  if (role) assert.equal(identity, role);
  assert.ok(["member", "owner"].includes(identity), "signed-in role missing");
  const terminalAllowed =
    identity === "owner" &&
    /^(?:(?:www\.)?cloudaicore\.com|localhost|127\.0\.0\.1|\[::1\])\.?$/iu.test(
      new URL(page.url()).hostname,
    );
  const originalDraft = await compose.inputValue();
  const draft = "Синтетична чернова за проверка на браузъра, без изпращане.";
  await compose.fill(draft);
  let checked = false;
  try {
    await page.locator("#nvRailMore").click();
    const services = page
      .locator(".v2-sheet[open], .v2-panel:not([hidden])")
      .first();
    await services.waitFor({ state: "visible", timeout: 5000 });
    await services
      .getByRole("button", { name: "Браузър", exact: true })
      .click();
    await panel.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await panel.locator('[data-web="question"]').count(), 0);
    // Browser opens a blank tab directly. The old Home subbutton is hidden.
    const address = panel.getByRole("textbox", { name: "Адрес на сайт" });
    const open = panel.getByRole("button", { name: "Отвори", exact: true });
    await address.waitFor({ state: "visible" });
    assert.equal(await address.inputValue(), "");
    assert.equal(await open.isVisible(), true);
    assert.equal(
      await panel.locator('[data-web="browser"]').isVisible(),
      false,
    );
    if (mobile) {
      assert.equal(await panelSwitch.getAttribute("aria-pressed"), "true");
      assert.equal(await chatSwitch.isVisible(), true);
    } else {
      const left = await compose.boundingBox();
      const right = await panel.boundingBox();
      assert.ok(
        left && right && left.x + left.width <= right.x + 1,
        JSON.stringify({ left, right }),
      );
    }
    await address.fill(BROWSER_FIXTURE_URL);
    await open.click();
    const gateway = panel.frameLocator(".nv-web-browser iframe:not([hidden])");
    const frame = gateway.locator("#nvWebContent");
    await frame.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await frame.getAttribute("src"), BROWSER_FIXTURE_URL);
    const sandbox = await frame.getAttribute("sandbox");
    assert.ok(sandbox !== null && !sandbox.includes("allow-same-origin"));
    if (fixture) {
      await gateway
        .frameLocator("#nvWebContent")
        .getByRole("heading", { name: "Synthetic browser address fixture" })
        .waitFor();
    }
    if (mobile) await chatSwitch.click();
    assert.equal(await compose.isVisible(), true);
    assert.equal(await compose.inputValue(), draft);
    await compose.fill(draft + " Проверено.");
    if (mobile) await panelSwitch.click();
    await panel.locator('[data-web="home"]').click();
    assert.equal(
      await panel.locator("[data-web-terminal]").isVisible(),
      terminalAllowed,
    );
    checked = true;
  } finally {
    if (await panelSwitch.isVisible()) await panelSwitch.click();
    if (await panel.isVisible())
      await panel.locator('[data-web="close"]').click();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await compose.isVisible(), true);
    if (checked)
      assert.equal(await compose.inputValue(), draft + " Проверено.");
    await compose.fill(originalDraft);
  }
}
