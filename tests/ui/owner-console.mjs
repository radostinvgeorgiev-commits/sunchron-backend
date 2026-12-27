import assert from "node:assert/strict";
import express from "express";
import { request as httpRequest } from "node:http";
import { ownerPageGate, ownerToolIdentity, requireWorkCenterOwner, isOwnerPageRequest } from "../../src/middleware/ownerWorkCenter.js";
import { redirectOldSiteName } from "../../src/middleware/redirectOldSiteName.js";
import { createApiRateLimiter } from "../../src/middleware/rateLimits.js";
import { createWorkspacesRouter } from "../../src/routes/workspacesRouter.js";
import { createFirestoreWorkspaceStore } from "../../src/services/firestoreWorkspaceStore.js";
import { createLocalDocumentStore } from "../../src/services/localDocumentStore.js";
import { loadWorkspaceState, saveWorkspaceState, saveWorkspaceMemoryMode } from "../../src/services/workspaceStateService.js";

export async function ownerConsole(browser, origin) {
  // Exercise the real page/role/host middleware; every other endpoint is the
  // offline UI stub. No host in this harness is resolved to the Internet.
  const app = express();
  const identify = (req) => {
    const member = /(?:^|;\s*)robot_role=member(?:;|$)/u.test(req.get("cookie") || "");
    return { role: member ? "member" : "owner", displayName: "Тестов профил", id: member ? "member" : "owner", memoryOwnerId: member ? "member" : "owner" };
  };
  app.use(redirectOldSiteName());
  const ownerPageRateLimiter = createApiRateLimiter({
    limit: 300, code: "OWNER_PAGE_RATE_LIMIT_EXCEEDED", skip: (req) => !isOwnerPageRequest(req),
  });
  app.use(ownerPageRateLimiter, ownerPageGate({ identify }));
  app.get("/api/auth/session", (req, res) => res.json({ configured: true, authenticated: true, user: identify(req) }));
  app.get("/api/tools/switches", (req, res) => {
    req.owner = identify(req);
    return res.json({ tools: [{ id: "personal-todos", on: true }], role: ownerToolIdentity(req).role });
  });
  app.get("/api/owner-probe", (req, res, next) => { req.owner = identify(req); next(); }, requireWorkCenterOwner, (_req, res) => res.json({ ok: true }));
  app.get("/api/connections", (_req, res) => res.json({ configured: true, connections: [{ client: "Antigravity" }] }));
  app.get("/api/github/status", (_req, res) => res.json({ configured: true, connected: true, authorized: true }));
  app.get("/health/integrations", (_req, res) => res.json({ tools: [
    { id: "github-copilot-agent", configured: true, enabled: true, executable: true, authenticated: true },
    { id: "google-cloud-read", configured: false, enabled: true, executable: true },
  ] }));
  app.use(express.json({limit: "8mb"}));
  const workspaceStore = createFirestoreWorkspaceStore({ documentStore: createLocalDocumentStore() });
  app.use("/api/workspaces", (req, res, next) => { req.owner = identify(req); next(); }, createWorkspacesRouter({
    load: (id) => loadWorkspaceState(id, { client: workspaceStore }),
    save: (id, value, options) => saveWorkspaceState(id, value, { ...options, client: workspaceStore }),
    saveMemoryMode: (id, mode) => saveWorkspaceMemoryMode(id, mode, { client: workspaceStore }),
  }));
  app.use(async (req, res) => {
    const response = await fetch(origin + req.originalUrl, {
      method: req.method,
      ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: JSON.stringify(req.body || {}), headers: { "content-type": "application/json" }}),
      redirect: "manual",
    });
    for (const header of ["content-type", "cache-control", "content-security-policy"]) {
      if (response.headers.get(header)) res.set(header, response.headers.get(header));
    }
    res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
  });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const port = server.address().port;
  const local = `http://127.0.0.1:${port}`;
  const consoleOrigin = `http://cloudaicore.com:${port}`;
  const customerOrigin = `http://novariumai.com:${port}`;
  const scopedBrowser = await browser.browserType().launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ["--no-sandbox", "--host-resolver-rules=MAP cloudaicore.com 127.0.0.1, MAP novariumai.com 127.0.0.1"],
  });
  try {
    for (const viewport of [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 844 }, { width: 1280, height: 800 }]) {
      const page = await scopedBrowser.newPage({ viewport, locale: "bg-BG" });
      try {
        let liveProbes=0;
        const watch = req => {
          const url = new URL(req.url());
          if(url.pathname==="/health/status" && url.searchParams.get("cached")!=="1") liveProbes++;
        };
        page.on("request",watch);
        await page.goto(consoleOrigin + "/owner");
        await page.locator("#ownerCockpit").waitFor();
        await page.locator("#assistantStatus").getByText("3/3 източника", { exact: true }).waitFor();
        await page.locator("[data-owner-probe]").waitFor({state:"visible"});
        assert.equal(liveProbes,0);
        if(viewport.width===390) {
          page.once("dialog", dialog=>dialog.dismiss());
          await page.locator("[data-owner-probe]").click();
          assert.equal(liveProbes,0);
          page.once("dialog", dialog=>dialog.accept());
          const explicit = page.waitForRequest(req=>new URL(req.url()).pathname==="/health/status" && !new URL(req.url()).search);
          await page.locator("[data-owner-probe]").click();
          await explicit;
          assert.equal(liveProbes,1);
        }
        page.off("request",watch);
        assert.match(await page.locator("#ownerGithubAgent").innerText(), /изпълнение не е проверено/u);
        assert.match(await page.locator("#ownerCloudAgent").innerText(), /неконфигурирано/u);
        assert.match(await page.locator("#ownerConnectedAgent").innerText(), /Antigravity: има разрешение; изпълнение не е проверено/u);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
        if (process.env.ROBOT_SHOT_DIR) await page.screenshot({fullPage:true,path:`${process.env.ROBOT_SHOT_DIR}/owner-console-${viewport.width}.png`});
        await page.getByRole("link", { name: "Отвори работата", exact: true }).click();
        await page.locator("#dataDrawer").waitFor({state:"visible"});
        assert.match(await page.locator("#dataDrawerTitle").innerText(), /Проекти и работни режими/u);
        assert.equal(await page.locator("#dataDrawer").getAttribute("aria-labelledby"), "dataDrawerTitle");
        const contrast = () => page.locator("#dataDrawer").evaluate((drawer) => {
          const rgb = (color) => color.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(Number);
          const light = (color) => rgb(color).map(x => { x /= 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((sum,x,i) => sum + x * [.2126,.7152,.0722][i], 0);
          return [".work-manager-intro", ".work-storage-note", ".work-project-context-form", ".work-project-tools label"].map(selector => {
            const style = getComputedStyle(drawer.querySelector(selector));
            const a = light(style.color), b = light(style.backgroundColor);
            return {selector, ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
          });
        });
        for (const theme of ["cosmos","day"]) {
          await page.evaluate((theme) => { NovariumTheme.setTheme(theme); NovariumTheme.setSeniorMode(true); }, theme);
          assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
          assert.ok((await contrast()).every(({ratio}) => ratio >= 4.5), JSON.stringify(await contrast()));
        }
        await page.evaluate(() => { NovariumTheme.setTheme("cosmos"); NovariumTheme.setSeniorMode(false); });
        await page.locator("#closeDataDrawerBtn").click();
        const ownerNav = page.locator(".nv-rail-owner");
        assert.equal(await ownerNav.isVisible(), viewport.width >= 901);
        if (viewport.width >= 901) {
          for (const id of ["nvRailProjects", "nvRailAssistants", "nvRailMemory", "nvRailControl"]) {
            const button = page.locator("#" + id);
            assert.ok(await button.isVisible() && await button.getAttribute("aria-label"));
          }
          await page.locator("#nvRailFold").click();
          assert.equal(await page.locator("#nvRailControl span").isVisible(), true);
          await page.locator("#nvRailFold").click();
          await page.locator("#nvRailProjects").focus();
          await page.keyboard.press("Enter");
          await page.locator("#dataDrawer").waitFor({state:"visible"});
          await page.locator("#closeDataDrawerBtn").click();
        } else {
          await page.locator("#nvRailMore").click();
          await page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first().getByRole("button",{name:"Работа",exact:true}).click();
          await page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first().getByRole("button",{name:"Проекти",exact:true}).click();
          await page.locator("#dataDrawer").waitFor({state:"visible"});
          await page.locator("#closeDataDrawerBtn").click();
        }
        if (viewport.width === 390 || viewport.width === 1280) {
          await page.goto(consoleOrigin + "/?owner_workspace=integrations");
          await page.locator("#dataDrawer").waitFor({ state: "visible" });
          assert.match(await page.locator("#dataDrawerTitle").innerText(), /Работен център/u);
          await page.locator(".action-center-card").first().waitFor();
          const checkCards = async (selectors) => {
            const values = await page.locator("#dataDrawer").evaluate((drawer, selectors) => {
              const light = (color) => color.match(/\d+(?:\.\d+)?/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4}).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
              return selectors.map(([cardSelector,textSelector]) => {
                const card=drawer.querySelector(cardSelector);
                const text=card.querySelector(textSelector);
                const foreground=getComputedStyle(text).color, background=getComputedStyle(card).backgroundColor;
                const fg=light(foreground), bg=light(background);
                return {cardSelector,textSelector,foreground,background,ratio:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)};
              });
            },selectors);
            assert.ok(values.every(value=>value.ratio>=4.5 && !value.background.startsWith("rgba(")),JSON.stringify(values));
          };
          for(const theme of ["cosmos","day"]) {
            await page.evaluate(theme=>{NovariumTheme.setTheme(theme);NovariumTheme.setSeniorMode(true)},theme);
            await checkCards([[".action-center-card","strong"],[".work-center-card","strong"],[".work-center-capability-group","strong"]]);
          }
          await page.evaluate(()=>{NovariumTheme.setTheme("cosmos");NovariumTheme.setSeniorMode(false)});
          await page.locator("#closeDataDrawerBtn").click();
          if(viewport.width>=901) await page.locator("#nvRailControl").click();
          else {
            await page.locator("#nvRailMore").click();
            await page.locator(".v2-sheet[open],.v2-panel:not([hidden])").first().getByRole("button",{name:"Работа",exact:true}).click();
          }
          await page.locator(".v2-sheet[open],.v2-panel:not([hidden])").first().getByRole("button",{name:"Активност",exact:true}).click();
          await page.locator(".activity-totals > div").first().waitFor();
          for(const theme of ["cosmos","day"]) {
            await page.evaluate(theme=>{NovariumTheme.setTheme(theme);NovariumTheme.setSeniorMode(true)},theme);
            await checkCards([[".activity-totals > div","strong"],[".activity-totals > div","span"]]);
          }
          await page.evaluate(()=>{NovariumTheme.setTheme("cosmos");NovariumTheme.setSeniorMode(false)});
          await page.locator("#closeDataDrawerBtn").click();
        }
        await page.goto(customerOrigin + "/?owner_workspace=work");
        await page.locator("#chatInput").waitFor({state:"visible"});
        assert.equal(await page.locator(".nv-rail-owner").isVisible(), false);
        await page.locator("#nvRailMore").click();
        const sheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
        await sheet.locator('[data-v2-sheet="memory"]').waitFor();
        for (const name of ["Асистенти / Работа", "Контролен панел", "Проекти", "Код", "Работен център", "Активност"]) {
          assert.equal(await sheet.getByRole("button", {name,exact:true}).count(), 0, name);
        }
        await sheet.locator(".v2-sheet-close").click();
        await page.locator("#brandAccountBtn").click();
        assert.equal(await page.getByRole("link", {name:"Режим Собственик",exact:true}).isVisible(), false);
        await page.keyboard.press("Escape");
        await page.locator("#chatInput").fill("Лична проверка");
        assert.equal(await page.locator("#chatInput").inputValue(), "Лична проверка");
        await page.locator("#nvRailMore").click();
        await sheet.getByRole("button", {name:"Памет",exact:true}).click();
        await sheet.getByRole("button",{name:"Запомнени факти",exact:true}).click();
        await page.locator('[data-memory-policy="disabled"]').waitFor();
        const saved = page.waitForResponse((response) =>
          response.url().endsWith("/api/workspaces/preferences") && response.request().method() === "PUT");
        await page.locator('[data-memory-policy="disabled"]').click();
        const result = await saved;
        assert.equal(result.ok(), true);
        assert.deepEqual((await result.json()).state, { preferences: { memoryMode: "disabled" } });
        const actual = await loadWorkspaceState("owner", { client: workspaceStore });
        assert.ok(actual.state.projects.length);
        assert.ok(actual.state.agents.length);
        assert.equal(actual.state.preferences.memoryMode, "disabled");
      } finally { await page.close(); }
    }
    // Real middleware tested over HTTP, no browser follows the external
    // canonical redirect. The caller's role never derives from the host.
    const manual = (host, path, cookie = "") => new Promise((resolve, reject) => {
      const req = httpRequest(local + path, { headers:{host,cookie,"sec-fetch-dest":"document"} }, (response) => {
        response.resume();
        resolve({ status: response.statusCode, headers: response.headers });
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal((await manual("novariumai.com","/owner")).status, 301);
    assert.equal((await manual("cloudaicore.com","/owner","robot_role=member")).status, 403);
    assert.equal((await manual("cloudaicore.com","/panel.html","robot_role=member")).status, 403);
    assert.equal((await manual("novariumai.com","/api/owner-probe")).status, 403);
    assert.equal((await manual("cloudaicore.com","/api/owner-probe","robot_role=member")).status, 403);
    assert.equal((await manual("cloudaicore.com","/api/owner-probe")).status, 200);
    const memberPage = await scopedBrowser.newPage({viewport:{width:390,height:844},locale:"bg-BG"});
    try {
      await memberPage.context().addCookies([{name:"robot_role",value:"member",domain:"novariumai.com",path:"/"}]);
      await memberPage.goto(customerOrigin);
      await memberPage.locator("#chatInput").waitFor({state:"visible"});
      await memberPage.waitForFunction(() => document.body.dataset.userRole === "member");
      assert.equal(await memberPage.locator(".nv-rail-owner").isVisible(), false);
      await memberPage.locator("#nvRailDay").click();
      await memberPage.locator(".v2-sheet[open], .v2-panel:not([hidden])").first().waitFor();
    } finally { await memberPage.close(); }
  } finally { await scopedBrowser.close(); server.close(); }
}
