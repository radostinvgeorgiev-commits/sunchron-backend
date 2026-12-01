import assert from "node:assert/strict";
import fs from "node:fs/promises";

export async function television(page, label) {
  const panel = page.locator(".community-dialog");
  const origin = new URL(page.url()).origin;
  try {
    const mobile = page.locator("#mobileMenuBtn");
    if (await mobile.isVisible() && !(await page.locator("#sidebar").evaluate((node) => node.classList.contains("mobile-visible")))) await mobile.click();
    if (!(await page.locator("#sidebarMore").evaluate((node) => node.open))) await page.locator("#sidebarMore > summary").click();
    await page.locator("#televisionBtn").click();
    await panel.locator(".tv-channel").first().waitFor({ timeout: 15000 });
    const total = Number(await panel.locator(".tv-total").innerText());
    assert(total > 2_000, `TV catalog incomplete: ${total}`);
    assert.equal(await panel.locator(".media-live-stations button").count(), 0);
    await panel.locator(".tv-bulgaria").click();
    assert((await panel.locator(".tv-channel").count()) >= 7);
    await panel.locator(".tv-search").fill("БНТ 1");
    assert.equal(await panel.locator(".tv-channel").count(), 1);
    await panel.locator(".tv-channel").click();
    const frame = panel.locator(".tv-player-frame");
    assert.equal(new URL(await frame.getAttribute("src"), origin).origin, origin);
    assert.equal(new URL(page.url()).origin, origin);
    await frame.waitFor();
    await panel.locator(".tv-stop").click();
    assert.equal(await panel.locator(".tv-player-frame").count(), 0);
    await panel.locator(".tv-country").selectOption("");
    await panel.locator(".tv-search").fill("France 24 Español");
    await panel.locator(".tv-channel").first().click();
    // An actual broadcaster probe, separate from deterministic UI acceptance.
    const liveVideo = page.frameLocator(".tv-player-frame").locator("#video");
    await liveVideo.waitFor({ state: "attached", timeout: 10000 });
    const playback = await liveVideo.evaluate(async (video) => {
      video.muted = true;
      video.play().catch(() => { /* The player reports the source failure. */ });
      return new Promise((resolve) => {
        const snapshot = () => ({ playing: !video.paused && video.videoWidth > 0 && video.currentTime > 0, readyState: video.readyState, width: video.videoWidth, time: video.currentTime, error: video.error?.code || null });
        const timer = setTimeout(() => { video.removeEventListener("timeupdate", success); resolve(snapshot()); }, 10000);
        const success = () => { if (snapshot().playing) { clearTimeout(timer); video.removeEventListener("timeupdate", success); resolve(snapshot()); } };
        video.addEventListener("timeupdate", success);
        success();
      });
    });
    console.log(`TV_PLAYBACK_PROBE ${label}: ${JSON.stringify(playback)}`);
    const overflow = await panel.locator(".tv-layout").evaluate((node) => node.scrollWidth > node.clientWidth + 2);
    assert.equal(overflow, false, "TV layout overflows");
    await fs.mkdir("test-results", { recursive: true });
    await panel.locator(".media-live").screenshot({ path: `test-results/television-${label}.png` });
    await panel.locator(".tv-stop").click();
  } finally {
    if (await panel.isVisible()) await panel.locator(".share-close").click();
  }
}
