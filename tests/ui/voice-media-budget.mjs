// Actual visible My Day voice-note UI with synthetic device/permission and mounted existing
// voice router + real Vertex adapter. No real microphone, provider or payment.
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { startStubServer } from "./stub-server.mjs";
import { createVoiceRouter } from "../../src/routes/voiceRouter.js";
import { createPublicAiBudgetContext } from "../../src/services/publicAiBudget.js";
import { transcribeVoice, parseAudioPayload } from "../../src/services/voiceTranscriptionService.js";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||"playwright");
const fixture=await startStubServer();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
const env={VERTEX_AI_ENABLED:"true",VERTEX_AI_PROJECT_ID:"project-123",VERTEX_AI_LOCATION:"global",VERTEX_AI_MODEL:"gemini-2.5-flash"};
const authClient={getRequestHeaders:async()=>({Authorization:"Bearer synthetic"})};
const reserve=[],calls=[];
const fetchImpl=async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return new Response(JSON.stringify({candidates:[{content:{parts:[{text:"Синтетичен глас 47.31"}]}}]}),{status:200});};
try {
  for(const [role,platform,expected] of [["owner","ios",0],["member","ios",1],["member","android",1]]){
    const identity={role,memoryOwnerId:"fixture-"+role+"-"+platform};
    const app=express();app.use(express.json(),(req,_res,next)=>{req.owner=identity;next();},
      createPublicAiBudgetContext({reserve:async(id,units)=>reserve.push({id:id.memoryOwnerId,units})}));
    app.use("/api/voice",createVoiceRouter({transcribe:body=>transcribeVoice(body,{env,authClient,fetchImpl})}));
    const page=await browser.newPage({viewport:{width:390,height:670},locale:"bg-BG",isMobile:true,hasTouch:true,
      userAgent:platform==="ios"?"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1":"Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36"});
    const before=reserve.length, prior=calls.length,requests=[];
    try{
      await page.route("**/*",route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
      await page.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authProvider:"identity-platform",authenticated:true,user:{id:identity.memoryOwnerId,email:"voice@example.invalid",displayName:"Fixture",role}}}));
      await page.route("**/api/todos",route=>route.fulfill({json:{items:[]}}));
      await page.route("**/api/voice/transcribe",async route=>{
        const body=route.request().postDataJSON();requests.push(body);
        const res=await request(app).post("/api/voice/transcribe").send(body);
        await route.fulfill({status:res.status,headers:res.headers,body:res.text});
      });
      await page.addInitScript(({platform})=>{
        Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}});
        class FixtureRecorder {
          static isTypeSupported(type){return type==="audio/mp4"}
          constructor(_stream,options={}){this.mimeType=options.mimeType||"audio/mp4";this.state="inactive";}
          start(){this.state="recording";}
          stop(){this.state="inactive";const bytes=new Uint8Array(1800);bytes.set([0,0,0,24,102,116,121,112],0);
            this.ondataavailable?.({data:new Blob([bytes],{type:this.mimeType})});void this.onstop?.();}
        }
        Object.defineProperty(window,"MediaRecorder",{value:FixtureRecorder,configurable:true});
        class FixtureRecognition {
          start(){this.onstart?.();setTimeout(()=>{this.onresult?.({resultIndex:0,results:[{0:{transcript:"Локална диктовка"},isFinal:true}]});this.onend?.();},10);}
          stop(){this.onend?.()}
        }
        Object.defineProperty(window,"SpeechRecognition",{value:FixtureRecognition,configurable:true});
      },{platform});
      await page.goto(fixture.origin+"/?lang=bg");
      await page.locator("#chatInput").waitFor({state:"visible"});
      await page.locator("#nvRailProjects").click();
      await page.locator('[data-v2-day="todos"]').click();
      const dialog=page.locator(".todo-dialog");
      await dialog.waitFor({state:"visible"});
      const mic=dialog.locator(".todo-record");
      await mic.click();
      await page.waitForFunction(()=>document.querySelector(".todo-record")?.classList.contains("listening"));
      await mic.click();
      await page.waitForFunction(()=>document.querySelector("#todoNote")?.value.includes("Синтетичен глас 47.31"));
      assert.equal(requests.length,1);assert.equal(calls.length-prior,1);
      assert.equal(parseAudioPayload(requests[0]).type,"audio/mp4");
      assert.equal(reserve.slice(before).reduce((sum,x)=>sum+x.units,0),expected);
      console.log("PASS",role,platform,"actual My Day mic flow, synthetic input; reserved",expected,"units");
    }finally{await page.close();}
  }
}finally{await browser.close();await new Promise(resolve=>fixture.server.close(resolve));}
