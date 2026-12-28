// Existing avatar composer → actual registry preview/prepare/run/artifact API,
// synthetic isolated roles, no provider or live data.
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROMIUM_PATH=/path/to/chromium node tests/ui/avatar-business-skills.mjs
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import express from "express";
import request from "supertest";
Object.assign(process.env,{NODE_ENV:"test",MEMORY_BACKEND:"local",PERSISTENCE_BACKEND:"local"});
const {createPersonalSkillService}=await import("../../src/services/personalSkillService.js");
const {createLocalDocumentStore}=await import("../../src/services/localDocumentStore.js");
const {createPersonalSkillsRouter}=await import("../../src/routes/personalSkillsRouter.js");
const {startStubServer}=await import("./stub-server.mjs");
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||"playwright");
const fixture=await startStubServer();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
const service=createPersonalSkillService({store:createLocalDocumentStore(),env:{}});
const external=[];
globalThis.fetch=async url=>{external.push(String(url));throw Error("No provider or external data")}
try{
  let ownerArtifact=null;
  for(const [role,host,marker] of [["owner","cloudaicore.com","alpha"],["member","novariumai.com","beta"]]){
    const identity={role,memoryOwnerId:"skill-preview-ui-"+marker};
    const app=express();app.set("trust proxy",1);
    app.use(express.json(),(req,res,next)=>{req.owner=identity;next()});
    app.use("/api/personal-skills",createPersonalSkillsRouter({service}));
    const posts=[];
    const page=await browser.newPage({viewport:role==="owner"?{width:1280,height:720}:{width:390,height:670},locale:"bg-BG",isMobile:role==="member",hasTouch:role==="member"});
    try{
      await page.route("**/*",route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
      await page.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authProvider:"identity-platform",authenticated:true,user:{id:identity.memoryOwnerId,email:marker+"@example.invalid",displayName:"Fixture",role}}}));
      await page.route(/\/api\/personal-skills(?:\/|$)/,async route=>{
        const req=route.request(),path=new URL(req.url()).pathname,method=req.method().toLowerCase();
        const call=request(app)[method](path).set("Host",host).set("X-Forwarded-Proto","https").set("Origin","https://"+host).set("Sec-Fetch-Site","same-origin");
        if(method==="post"){const body=req.postDataJSON();posts.push({path,body});call.send(body)}
        const res=await call;
        await route.fulfill({status:res.status,headers:res.headers,body:res.text??res.body});
      });
      await page.goto(fixture.origin+"/?lang=bg");
      await page.waitForFunction(()=>window.SynchronChat?.busy()===false);
      if(ownerArtifact){
        assert.equal(await page.evaluate(async path=>(await fetch(path)).status,ownerArtifact),404);
      }
      await page.locator("#composerAvatarTaskBtn").click();
      const spec=role==="owner"
        ? {id:"business/unit-economics-report", title:"Сметка на цена, марж и рентабилност", fields:{currency:"BGN",price:"12.30",variableCost:"5.10",fixedCosts:"100.01",quantity:"20"}, report:"unit-economics.txt",expected:"Месечен оперативен резултат: 43.99",tool:"personal-unit-economics"}
        : {id:"business/meeting-action-register",title:"Регистър на задачи от среща",fields:{title:"Synthetic meeting",decisions:"Test decision",actions:"Check fixture | Tester | 2027-01-31\nReview totals | |"},report:"meeting-register.txt",expected:"Check fixture | Tester | 2027-01-31",tool:"personal-meeting-register"};
      const skill=page.locator(`[data-v2-personal-skill="${spec.id}"]`);
      await skill.getByRole("button",{name:"Подготви лична задача"}).click();
      if(role==="owner") assert.match(await skill.innerText(), /Валута \(само EUR, BGN, USD, GBP\)/u);
      for(const [name,value] of Object.entries(spec.fields)) await skill.locator(`[name="${name}"]`).fill(value);
      await skill.getByRole("button",{name:/Прегледай предложение/}).click();
      await skill.getByRole("button",{name:/Потвърди и подготви/}).waitFor();
      assert.equal(posts.length,1);assert.match(posts[0].path,/\/assistant\/preview$/);
      assert.deepEqual(await service.list(identity.memoryOwnerId),[]);
      assert.match(await skill.innerText(),/Няма създадена задача или изпратен имейл/u);
      await skill.getByRole("button",{name:/Потвърди и подготви/}).click();
      await skill.getByText("Аватарът подготви задачата.",{exact:false}).waitFor();
      assert.equal(posts.length,2);assert.match(posts[1].path,/\/assistant\/prepare$/);
      assert.equal((await service.list(identity.memoryOwnerId))[0].status,"ready");
      await skill.getByRole("button",{name:"Виж задачите ми"}).click();
      const job=page.locator('[data-v2-day-run]').filter({hasText:spec.title});
      await job.getByRole("button",{name:"Изпълни",exact:true}).click();
      await job.getByText("Завършена",{exact:true}).waitFor();
      assert.equal(posts.length,3);assert.match(posts[2].path,/\/run$/);
      const artifact=job.getByRole("link",{name:new RegExp(spec.report)});
      const path=await artifact.getAttribute("href");
      const content=await page.evaluate(async p=>{const r=await fetch(p);return {status:r.status,text:await r.text(),sha:r.headers.get("x-artifact-sha256")}},path);
      assert.equal(content.status,200);assert.ok(content.text.includes(spec.expected));
      assert.equal(content.sha,createHash("sha256").update(content.text).digest("hex"));
      assert.ok((await job.innerText()).includes(content.sha));assert.ok((await job.innerText()).includes(spec.tool));
      if(role==="owner")ownerArtifact=path;
      console.log("PASS",role,host,"actual composer proposal→confirm→My Day manual run→artifact SHA; isolated, no AI");
    }finally{await page.close()}
  }
  assert.deepEqual(external,[]);
}finally{await browser.close();await new Promise(resolve=>fixture.server.close(resolve))}
