// Actual visible app and existing list routers, synthetic identities only.
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createRequireOwnerSession } from "../../src/middleware/ownerAuth.js";
import { createTaskRunsRouter } from "../../src/routes/taskRunsRouter.js";
import { createKnowledgeFilesRouter } from "../../src/routes/knowledgeFilesRouter.js";
import { voiceRequestBinding } from "../../src/utils/voiceBinding.js";
import { directMessageHandleForOwner } from "../../src/services/directMessageService.js";
import { startStubServer } from "./stub-server.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const stub = await startStubServer();
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROME_PATH,args:["--no-sandbox","--disable-dev-shm-usage"]});
const A={id:"a",memoryOwnerId:"fixture:panel-a",authProvider:"identity-platform",role:"owner"},B={id:"b",memoryOwnerId:"fixture:panel-b",authProvider:"identity-platform",role:"member"};
let current=A, hold=null, entered=null, holdLogout=null;
const reads=[];
const app=express();
app.use(createRequireOwnerSession({getUserSession: async()=>({user:current}),getSession:async()=>null}));
const list=async(kind,ownerId)=>{
  reads.push([kind,ownerId]);
  if(hold){const promise=hold;entered?.();await promise;}
  return kind==="tasks"?[{title:`${ownerId} private task`,status:"running"}]:[{name:`${ownerId} private file`}];
};
app.use("/api/task-runs",createTaskRunsRouter({list:({ownerId})=>list("tasks",ownerId)}));
app.use("/api/knowledge-files",createKnowledgeFilesRouter({service:{list:ownerId=>list("uploads",ownerId)}}));
const api=request(app);
const context=await browser.newContext({viewport:{width:1280,height:800},locale:"bg-BG",serviceWorkers:"block"});
const setup=async(page)=>{
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.origin===stub.origin)return route.continue();
    if(url.href==="https://example.org/"&&route.request().isNavigationRequest())return route.fulfill({contentType:"text/html",body:"<h1>Synthetic local preview</h1>"});
    return route.abort();
  });
  await page.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authenticated:true,user:{id:current.id,displayName:"Fixture",role:current.role,authProvider:current.authProvider,dmHandle:directMessageHandleForOwner(current),voiceBinding:voiceRequestBinding(current)}}}));
  const listRoute=async route=>{
    const url=new URL(route.request().url()),binding=route.request().headers()["x-novarium-panel-binding"];
    if(route.request().method()!=="GET" || !binding)return route.continue();
    const reply=await api.get(url.pathname+url.search).set("X-Novarium-Panel-Binding",binding);
    try{await route.fulfill({status:reply.status,json:reply.body});}catch{/* canceled real browser fetch */}
  };
  await page.route("**/api/task-runs?limit=10",listRoute);
  await page.route("**/api/knowledge-files",listRoute);
  await page.route("**/api/auth/logout",async route=>{
    if(holdLogout)await holdLogout;
    try{await route.fulfill({json:{authenticated:false,pushRevoked:true}});}catch{}
  });
};
const open=async page=>{
  await page.evaluate(()=>document.getElementById("webPanelBtn").click());
  const panel=page.locator("#nvWebPanel");await panel.waitFor({state:"visible"});return panel;
};
const home=panel=>panel.locator('[data-web="home"]').click();
const task=panel=>panel.locator('[data-web="tasks"]').click();
const uploads=panel=>panel.locator('[data-web="uploads"]').click();
try {
  const page=await context.newPage();await setup(page);await page.goto(stub.origin);await page.locator("#chatInput").waitFor();
  const draft="Непратена чернова";await page.locator("#chatInput").fill(draft);
  let panel=await open(page);
  assert.match(await panel.locator(".nv-web-boundary").innerText(),/Ръчен преглед.*няма свързан виртуален компютър/u);
  assert.equal(await panel.locator("[data-web-terminal]").isVisible(),true);
  await task(panel);await panel.getByText(`${A.memoryOwnerId} private task`,{exact:false}).waitFor();
  await home(panel);await uploads(panel);await panel.getByText(`${A.memoryOwnerId} private file`).waitFor();
  assert.deepEqual(reads,[["tasks",A.memoryOwnerId],["uploads",A.memoryOwnerId]]);
  // The old duplicate Manage files button bypassed the panel-bound list and
  // opened an unbound knowledge-files dialog after a stale cookie switch.
  current=B;
  assert.equal(await panel.getByRole("button",{name:"Управление на файловете"}).count(),0);
  assert.equal(await panel.locator(".nv-web-data button, .nv-web-data a").count(),0);
  assert.equal(await page.locator(".knowledge-dialog:not([hidden])").count(),0);
  await home(panel);
  assert.equal(await panel.locator('[data-web="plugins"]').count(),0);
  assert.equal(await panel.getByRole("button",{name:"Разрешения на инструментите"}).count(),0);
  assert.equal(await page.locator("#dataDrawer").isVisible(),false);
  assert.equal(await page.locator("#toolsBtn").count(),1); // dedicated entry remains
  assert.equal(reads.length,2);
  current=A;
  await home(panel);await panel.locator('input[name="address"]').fill("example.org");await panel.locator('input[name="address"]').press("Enter");
  await panel.frameLocator(".nv-web-browser iframe").frameLocator("#nvWebContent").getByRole("heading",{name:"Synthetic local preview"}).waitFor();
  // Cookie/role changes without an observable same-document signal: the
  // actual server guard denies before the service reads the new account.
  current=B;await home(panel);await task(panel);await panel.waitFor({state:"hidden"});
  assert.equal(reads.length,2);assert.equal(await panel.locator("iframe").count(),0);
  assert.equal(await page.locator("#chatInput").inputValue(),draft);
  current={...A,role:"member"};panel=await open(page);await uploads(panel);await panel.waitFor({state:"hidden"});assert.equal(reads.length,2);
  current=A;panel=await open(page);await panel.locator('input[name="address"]').fill("example.org");await panel.locator('input[name="address"]').press("Enter");
  await panel.locator(".nv-web-browser iframe").waitFor();await home(panel);
  let release;hold=new Promise(resolve=>{release=resolve;});const readEntered=new Promise(resolve=>{entered=resolve;});
  await task(panel);await readEntered;
  // Same-origin actual second tab signs in as B. The old A panel disappears
  // before the delayed A response resolves, preserving the unrelated draft.
  current=B;const other=await context.newPage();await setup(other);await other.goto(stub.origin);await other.locator("#chatInput").waitFor();
  await panel.waitFor({state:"hidden"});assert.equal(await panel.locator("iframe").count(),0);assert.equal(await panel.locator(".nv-web-data").textContent(),"");
  release();hold=null;entered=null;
  assert.equal(await page.evaluate(()=>globalThis.NovariumWebPanel.openBrowser()),false);
  assert.equal(await page.locator("#chatInput").inputValue(),draft);
  const memberPanel=await open(other);assert.equal(await memberPanel.locator("[data-web-terminal]").isVisible(),false);
  await task(memberPanel);await memberPanel.getByText(`${B.memoryOwnerId} private task`,{exact:false}).waitFor();
  await home(memberPanel);await uploads(memberPanel);await memberPanel.getByText(`${B.memoryOwnerId} private file`).waitFor();
  assert.equal(await memberPanel.locator(".nv-web-data button, .nv-web-data a").count(),0);
  // A local file read held beyond real logout must never repopulate DOM.
  await home(memberPanel);
  await other.evaluate(()=>{File.prototype.text=function(){return new Promise(resolve=>{window.__releaseLocalFile=resolve;});};});
  await memberPanel.locator(".nv-web-file").setInputFiles({name:"fixture.txt",mimeType:"text/plain",buffer:Buffer.from("private local bytes")});
  await other.waitForFunction(()=>typeof window.__releaseLocalFile==="function");
  await other.locator("#chatInput").fill("B unrelated draft");
  let releaseLogout;holdLogout=new Promise(resolve=>{releaseLogout=resolve;});
  // Actual existing logout click dispatches signed-out immediately, before fetch completes.
  await other.evaluate(()=>document.getElementById("logoutBtn").click());
  await memberPanel.waitFor({state:"hidden"});assert.equal(await memberPanel.locator(".nv-web-file-view").textContent(),"");
  await other.evaluate(()=>window.__releaseLocalFile("old local bytes"));
  assert.equal(await memberPanel.locator(".nv-web-file-view").textContent(),"");assert.equal(await other.locator("#chatInput").inputValue(),"B unrelated draft");
  assert.equal(await other.evaluate(()=>globalThis.NovariumWebPanel.openBrowser()),false);
  releaseLogout();holdLogout=null;
  console.log("PASS actual owner/member normal lists, manual label and owner-only external terminal, stale cookie/role denied before read, real account-tab switch aborts delayed list and destroys iframe, actual signout before response clears delayed file and preserves draft; no external provider calls");
} finally { await context.close();await browser.close();await new Promise(resolve=>stub.server.close(resolve)); }
