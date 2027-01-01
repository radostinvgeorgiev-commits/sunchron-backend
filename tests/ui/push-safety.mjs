// Actual existing site scripts + signed-in synthetic roles. No browser
// permission prompt from OS, FCM SDK, registered provider token or cross-origin requests.
import assert from "node:assert/strict";
import {startStubServer} from "./stub-server.mjs";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||"playwright");
const fixture=await startStubServer();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
const context=await browser.newContext({locale:"bg-BG",viewport:{width:1280,height:720},serviceWorkers:"block"});
const providerRequests=[];
try{
  await context.route("**/*",route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
  await context.addInitScript(()=>{
    window.__permissionRequests=0;window.__permissionAnswer="denied";window.__noticeCount=0;
    class FixtureNotification{
      static permission="default";
      static async requestPermission(){window.__permissionRequests++;FixtureNotification.permission=window.__permissionAnswer;return window.__permissionAnswer;}
      constructor(){window.__noticeCount++;}
    }
    Object.defineProperty(window,"Notification",{value:FixtureNotification,configurable:true});
  });
  async function profile(role,marker,viewport){
    const page=await context.newPage();await page.setViewportSize(viewport);
    page.on("request",req=>{if(new URL(req.url()).pathname.includes("/push-token"))providerRequests.push(req.url());});
    await page.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authProvider:"identity-platform",authenticated:true,user:{id:marker,email:marker+"@example.invalid",displayName:"Fixture",role,authProvider:"identity-platform"}}}));
    await page.route("**/api/routines",route=>route.fulfill({json:{items:[],starters:[],schedules:[]}}));
    await page.goto(fixture.origin+"/?lang=bg");
    await page.locator("#chatInput").waitFor({state:"visible"});
    await page.locator("#nvRailProjects").click();
    await page.locator('[data-v2-day="routines"]').click();
    const dialog=page.locator(".routines-dialog");
    await dialog.waitFor({state:"visible"});
    assert.equal(await page.evaluate(()=>window.__permissionRequests),0);
    assert.match(await dialog.innerText(),/Само докато страницата е отворена и активна/u);
    return {page,dialog};
  }
  const owner=await profile("owner","fixture-owner",{width:1280,height:720});
  const ownerTime=owner.dialog.locator(".routines-reminder-time");
  await ownerTime.fill("11:30");
  await owner.dialog.locator(".routines-reminder-btn").click();
  await owner.dialog.getByText("Известията не са разрешени. Напомнянето не е включено.").waitFor();
  await owner.page.evaluate(()=>{window.__permissionAnswer="granted";});
  await owner.dialog.locator(".routines-reminder-btn").click();
  await owner.dialog.getByText(/Не работи при затворено приложение/u).waitFor();
  assert.equal(await owner.page.evaluate(()=>localStorage.getItem("novariumRoutineReminderTime:v2:identity-platform%3Afixture-owner")),"11:30");
  const member=await profile("member","fixture-member",{width:390,height:670});
  assert.equal(await member.dialog.locator(".routines-reminder-time").inputValue(),"08:30");
  await owner.dialog.locator(".routines-reminder-btn").waitFor({state:"visible"});
  await owner.page.waitForFunction(()=>document.querySelector(".routines-reminder-btn")?.disabled===true);
  await member.dialog.locator(".routines-reminder-time").fill("12:30");
  await member.page.evaluate(()=>{window.__permissionAnswer="granted";});
  await member.dialog.locator(".routines-reminder-btn").click();
  await member.dialog.getByText(/Не работи при затворено приложение/u).waitFor();
  await member.dialog.locator(".routines-reminder-off").click();
  await member.dialog.getByText("Напомнянето е изключено.").waitFor();
  assert.equal(await member.page.evaluate(()=>localStorage.getItem("novariumRoutineReminderTime:v2:identity-platform%3Afixture-member")),null);
  assert.deepEqual(providerRequests,[]);
  console.log("PASS owner desktop and member mobile: actual Day→Routines UI consent, denial, active-page limitation, account switch fence, disable; no automatic FCM enrollment");
}finally{
  await context.close();await browser.close();await new Promise(resolve=>fixture.server.close(resolve));
}
