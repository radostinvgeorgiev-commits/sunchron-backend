import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// РАДКО, 14.12.2026: cloudaicore.com is the owner's work center,
// novariumai.com the clean site for customers, from one code base.
const index = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

test("only novariumai.com and www.novariumai.com count as the customers' site", async () => {
  const { isCustomerSite, isWorkCenterSite } = await import("../public/v2/more.mjs");
  for (const host of ["cloudaicore.com", "www.cloudaicore.com", "localhost", "127.0.0.1", "[::1]"]) assert.equal(isWorkCenterSite(host), true, host);
  for (const host of ["novariumai.com", "run.app", "cloudaicore.com.evil.test", ""]) assert.equal(isWorkCenterSite(host), false, host);
  for (const host of ["novariumai.com", "www.novariumai.com", "NovariumAI.com", "novariumai.com."]) {
    assert.equal(isCustomerSite(host), true, host);
  }
  for (const host of ["cloudaicore.com", "www.cloudaicore.com", "localhost", "127.0.0.1", "novariumai.com.evil.test", "xnovariumai.com", "", undefined]) {
    assert.equal(isCustomerSite(host), false, String(host));
  }
});

test("the owner's work buttons are marked for the work center and hidden on the customers' site", () => {
  for (const id of ["projectsMenuBtn", "codeMenuBtn", "workCenterBtn", "activityBtn"]) {
    assert.match(index, new RegExp(`<button id="${id}" type="button" data-owner-only data-work-center-only>`), id);
  }
  // „Работа“ and the whole „Проекти & Код & Терминал“ group are the work
  // center's too: on the customers' site nothing is left of it (РАДКО 14.12).
  assert.match(index, /<details class="sidebar-group" id="module-projects-code-terminal" data-owner-only data-work-center-only hidden>/u);
  assert.match(index, /<button id="workModeToolbarBtn" type="button" data-interaction-mode="work" data-owner-only data-work-center-only /u);
  assert.match(app, /if \(!isWorkCenterSite\(\)\) \{\s*for \(const item of document\.querySelectorAll\("\[data-work-center-only\]"\)\) \{\s*item\.hidden = true;/u);
  // The same test of the name in both places.
  const pattern = /\/\^\(\?:www\\\.\)\?novariumai\\\.com\\\.\?\$\/iu/u;
  assert.match(app, pattern);
  assert.match(readFileSync(new URL("../public/v2/owner-access.mjs", import.meta.url), "utf8"), pattern);
});
