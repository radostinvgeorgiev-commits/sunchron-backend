import assert from "node:assert/strict";
import fs from "node:fs/promises";

export async function television(page, label) {
  const panel = page.locator(".community-dialog");
  const origin = new URL(page.url()).origin;
  try {
    const mobile = page.locator("#mobileMenuBtn");
    if (await mobile.isVisible() && !(await page.locator("#sidebar").evaluate((node) => node.classList.contains("mobile-visible")))) await mobile.click();
    const media = page.locator("#module-media");
    if (!(await media.evaluate((node) => node.open))) await media.locator(":scope > summary").click();
    await page.locator("#televisionBtn").click();
    await panel.locator(".tv-channel").first().waitFor({ timeout: 15000 });
    const total = Number(await panel.locator(".tv-total").innerText());
    assert(total > 2_000, `TV catalog incomplete: ${total}`);
    assert.equal(await panel.locator(".media-live-stations button").count(), 0);
    await panel.locator(".tv-bulgaria").click();
    assert.match(await panel.locator(".tv-catalog-status").innerText(), /89\s*\//u);
    await panel.locator(".tv-more").click();
    assert((await panel.locator(".tv-channel").count()) >= 89);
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
    // Measure decoded frames, not only a live stream's nonzero starting PTS.
    // Broadcaster availability is logged separately from deterministic UI checks.
    const names = label === "phone" ? ["France 24 Español"]
      : ["City TV", "TV1", "Das Erste", "TRT 1", "ABP Ananda", "Record News", "France 24 Español"];
    const probes = [];
    for (const name of names) {
      await panel.locator(".tv-search").fill(name);
      await panel.locator(".tv-channel").first().click();
      const liveVideo = page.frameLocator(".tv-player-frame").locator("#video");
      await liveVideo.waitFor({ state: "attached", timeout: 10000 });
      const playback = await liveVideo.evaluate(async (video) => {
        video.muted = true;
        video.play().catch(() => { /* The player reports the source failure. */ });
        return new Promise((resolve) => {
          const snapshot = () => ({
            playing: !video.paused && video.readyState >= 3 && (video.getVideoPlaybackQuality?.().totalVideoFrames || 0) > 2,
            readyState: video.readyState, width: video.videoWidth, height: video.videoHeight, time: video.currentTime,
            frames: video.getVideoPlaybackQuality?.().totalVideoFrames || 0, error: video.error?.code || null,
            state: document.getElementById("screen").dataset.state,
            mode: document.getElementById("screen").dataset.qualityMode || "native",
            detail: document.getElementById("screen").dataset.errorDetail || null,
            http: document.getElementById("screen").dataset.httpStatus || null,
          });
          const finish = () => { clearInterval(interval); clearTimeout(timer); resolve(snapshot()); };
          const interval = setInterval(() => { if (snapshot().playing) finish(); }, 250);
          const timer = setTimeout(finish, 15000);
        });
      });
      probes.push({ name, ...playback });
      console.log(`TV_PLAYBACK_PROBE ${label} ${name}: ${JSON.stringify(playback)}`);
      assert.equal(await page.frameLocator(".tv-player-frame").locator("select").count(), 0, "quality must be fully automatic");
      assert.equal(new URL(page.url()).origin, origin);
    }
    const overflow = await panel.locator(".tv-layout").evaluate((node) => node.scrollWidth > node.clientWidth + 2);
    assert.equal(overflow, false, "TV layout overflows");
    await fs.mkdir("test-results", { recursive: true });
    await fs.writeFile(`test-results/television-${label}.json`, JSON.stringify(probes, null, 2));
    await panel.locator(".media-live").screenshot({ path: `test-results/television-${label}.png` });
    await panel.locator(".tv-stop").click();
  } finally {
    if (await panel.isVisible()) await panel.locator(".share-close").click();
  }
}
