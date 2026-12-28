// Actual composer + actual /chat route for both sites, with isolated synthetic
// tenants. No network/provider or real personal data. Standalone local robot:
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROMIUM_PATH=/path/to/chromium node tests/ui/personal-local-reads.mjs
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
Object.assign(process.env,{NODE_ENV:"test",MEMORY_BACKEND:"local",PERSISTENCE_BACKEND:"local",OPENAI_API_KEY:"fixture-only"});
const {default:router}=await import("../../src/routes/chat.js");
const {getPersonalTodoService}=await import("../../src/services/personalTodoService.js");
const {saveProfileMemory}=await import("../../src/services/memoryService.js");
const {getProductPlansService}=await import("../../src/services/productPlansService.js");
const {createPublicAiBudgetContext}=await import("../../src/services/publicAiBudget.js");
const {startStubServer}=await import("./stub-server.mjs");
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||"playwright");
const fixture=await startStubServer();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
const calls=[],billing=[];
globalThis.fetch=async url=>{calls.push(String(url));throw new Error("No provider")};
for(const name of ["reserve","refund","usage","useFreeChat"]) getProductPlansService()[name]=async()=>{billing.push(name);throw new Error("No billing")};
try{
  for(const [role,host,marker,other] of [["owner","cloudaicore.com","alpha","beta"],["member","novariumai.com","beta","alpha"]]){
    const identity={role,memoryOwnerId:"fixture-personal-ui-"+marker};
    await getPersonalTodoService().add(identity.memoryOwnerId,[{text:"Fixture task "+marker}]);
    await saveProfileMemory("Обичам само тестова напитка "+marker+".","fixture","personal",identity.memoryOwnerId);
    await saveProfileMemory("Не обичам тестова напитка "+marker+".","fixture","personal",identity.memoryOwnerId);
    const handler=express().use(express.json(),(req,res,next)=>{req.owner=identity;next()},createPublicAiBudgetContext(),router);
    const submissions=[];
    const page=await browser.newPage({viewport:role==="owner"?{width:1280,height:720}:{width:390,height:670},locale:"bg-BG",isMobile:role==="member",hasTouch:role==="member"});
    try {
      await page.route("**/*",route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
      await page.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authProvider:"identity-platform",authenticated:true,user:{id:identity.memoryOwnerId,email:marker+"@example.test",displayName:"Fixture",role}}}));
      await page.route("**/chat/chat",async route=>{
        const body=route.request().postDataJSON();submissions.push(body);
        const result=await request(handler).post("/chat").set("Host",host).send(body);
        await route.fulfill({status:result.status,headers:result.headers,body:result.text});
      });
      await page.goto(fixture.origin+"/?lang=bg");
      await page.waitForFunction(()=>window.SynchronChat?.busy()===false);
      await page.locator("#councilModeBtn").click();
      await page.locator('input[name="councilProvider"][value="vertex-open"]').check();
      for(const [prompt,expected] of [["Покажи задачите ми","Fixture task "+marker],["Провери библиотеката","тестова напитка "+marker]]){
        if(await page.locator("#councilModeBtn").getAttribute("aria-pressed")!=="true") await page.locator("#councilModeBtn").click();
        const before=submissions.length;
        await page.locator("#chatInput").fill(prompt);
        await page.locator("#sendBtn").click();
        await page.getByText(expected,{exact:false}).first().waitFor({state:"visible"});
        await page.waitForFunction(()=>window.SynchronChat?.busy()===false);
        assert.equal(submissions.length,before+1);
        assert.equal(submissions.at(-1).council,true);
        assert.equal(submissions.at(-1).councilIntentId,undefined);
        assert.equal(submissions.at(-1).message,prompt);
        const answer=await page.locator(".assistant-turn").last().innerText();
        assert.ok(answer.includes(expected),answer);
        assert.ok(!answer.includes(other),answer);
        assert.match(answer,/0 единици/u);
        assert.equal(await page.locator(".council-card").count(),0);
        assert.equal(await page.locator("#sendBtn").isEnabled(),true);
      }
      console.log("PASS",role,host,"actual Council composer → own local todo and transient Librarian; no cards; composer released");
    }finally{await page.close()}
  }
  assert.deepEqual(calls,[]);assert.deepEqual(billing,[]);
}finally{await browser.close();await new Promise(resolve=>fixture.server.close(resolve))}
