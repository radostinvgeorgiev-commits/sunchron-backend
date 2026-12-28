import assert from "node:assert/strict";
import { voiceRequestBinding } from "../../src/utils/voiceBinding.js";
import { startStubServer } from "./stub-server.mjs";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||"playwright");
const fixture=await startStubServer();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
try{
  for(const [role,platform,viewport] of [["owner","ios",{width:430,height:670}],["member","ios",{width:320,height:570}],["member","android",{width:390,height:670}]]){
    const context=await browser.newContext({viewport,locale:"bg-BG",isMobile:true,hasTouch:true,
      userAgent:platform==="ios"?"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1":"Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36"});
    const page=await context.newPage();
    const voice=[],live=[],chat=[];
    const identity={id:"fixture-"+role+"-"+platform,memoryOwnerId:"fixture:"+role+":"+platform,authProvider:"identity-platform",role};
    let currentIdentity=identity,holdResponse=null,responseSettled=null,holdLiveToken=null,liveSettled=null;
    const sessionUser=id=>({id:id.id,email:"voice@example.invalid",displayName:"Fixture",role:id.role,authProvider:id.authProvider,voiceBinding:voiceRequestBinding(id)});
    try{
      await page.route("**/*",route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
      await page.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authProvider:"identity-platform",authenticated:true,user:sessionUser(currentIdentity)}}));
      await page.route("**/api/live/token",async route=>{
        live.push(route.request().url());
        if(holdLiveToken)await holdLiveToken;
        try{await route.fulfill({json:{token:"fixture-only",wsUrl:"wss://nonprovider.invalid/",model:"fixture"}});}catch{}finally{liveSettled?.();}
      });
      await page.route("**/chat/chat",route=>{chat.push(route.request().url());return route.fulfill({status:400,json:{error:"unexpected chat"}});});
      await page.route("**/api/voice/transcribe",async route=>{
        const body=route.request().postDataJSON();voice.push(body);
        if(body.voiceClient!=="plain-dictation-v1"||body.expectedVoiceBinding!==voiceRequestBinding(currentIdentity))
          return route.fulfill({status:409,json:{code:"VOICE_IDENTITY_CHANGED",error:"Профилът за диктовката е променен. Обнови страницата."}});
        if(holdResponse)await holdResponse;
        try{await route.fulfill({json:{provider:"vertex-gemini",text:"Синтетичен сървърен текст"}});}catch{}finally{responseSettled?.();}
      });
      await page.addInitScript(()=>{
        window.__stopTrack=0;window.__permissionCalls=0;window.__denyMic=false;window.__holdMic=false;
        window.__wsCalls=0;window.__recognitionAbort=0;window.__holdRecognition=false;
        Object.defineProperty(window,"WebSocket",{value:class {constructor(){window.__wsCalls++;throw Error("unexpected WebSocket in fixture");}},configurable:true});
        Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:async()=>{
          window.__permissionCalls++;if(window.__denyMic)throw new DOMException("denied","NotAllowedError");
          if(window.__holdMic)await new Promise(resolve=>{window.__releaseMic=resolve;});
          return {getTracks:()=>[{stop(){window.__stopTrack++;}}]};
        }}});
        class FixtureRecorder{
          static isTypeSupported(type){return type==="audio/mp4"}
          constructor(_stream,options={}){this.mimeType=options.mimeType||"audio/mp4";this.state="inactive";}
          start(){this.state="recording";}
          stop(){this.state="inactive";const bytes=new Uint8Array(1800);bytes.set([0,0,0,24,102,116,121,112],0);
            this.ondataavailable?.({data:new Blob([bytes],{type:this.mimeType})});void this.onstop?.();}
        }
        Object.defineProperty(window,"MediaRecorder",{value:FixtureRecorder,configurable:true});
        class FixtureRecognition{
          start(){this.onstart?.();if(window.__holdRecognition)return;setTimeout(()=>{this.onresult?.({resultIndex:0,results:[{0:{transcript:"Синтетична браузърна диктовка"},isFinal:true}]});this.onend?.();},10);}
          stop(){this.onend?.()}
          abort(){window.__recognitionAbort++}
        }
        Object.defineProperty(window,"SpeechRecognition",{value:FixtureRecognition,configurable:true});
      });
      await page.goto(fixture.origin+"/?lang=bg");
      await page.locator("#chatInput").waitFor({state:"visible"});
      await page.locator("#chatInput").fill("Запазен чернови текст");
      const menu=page.locator("#liveVoiceMenuBtn"),dialog=page.locator(".live-voice-dialog");
      assert.equal(await menu.count(),1);
      await menu.click();await dialog.waitFor({state:"visible"});
      assert.equal(await dialog.getAttribute("aria-labelledby"),"novariumVoiceMenuTitle");
      assert.equal(await dialog.getAttribute("aria-modal"),"true");
      assert.equal(await dialog.evaluate(node=>node.parentElement===document.body),true);
      assert.equal(await dialog.locator("#novariumVoiceMenuTitle").innerText(),"Глас с аватара");
      assert.match(await dialog.locator(".live-voice-note").innerText(),/Gemini Live/u);
      assert.match(await dialog.locator(".plain-dictation-note").innerText(),/Диктовката добавя текст/u);
      assert.ok(await dialog.locator(".plain-dictation-browser").isVisible());
      assert.ok(await dialog.locator(".plain-dictation-server").isVisible());
      assert.equal(await page.evaluate(()=>document.activeElement?.className),platform==="ios"?"plain-dictation-server":"plain-dictation-browser");
      await dialog.locator(".live-voice-start").focus();await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(()=>document.activeElement?.className),"share-close");
      await page.keyboard.press("Shift+Tab");
      assert.match(await page.evaluate(()=>document.activeElement?.className),/live-voice-start/u);
      // Synthetic previous Live DOM transcript (no provider session). A
      // normal dismissal erases it, preserving the independent text draft.
      await dialog.locator(".live-voice-transcript").evaluate(node=>{node.textContent="Стар частен Live текст";});
      await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
      assert.equal(await dialog.locator(".live-voice-transcript").textContent(),"");
      assert.equal(await page.locator("#chatInput").inputValue(),"Запазен чернови текст");
      assert.equal(await page.evaluate(()=>document.activeElement?.id),"liveVoiceMenuBtn");
      await menu.click();await dialog.waitFor({state:"visible"});
      assert.equal(await dialog.locator(".live-voice-transcript").textContent(),"");
      await dialog.locator(".live-voice-transcript").evaluate(node=>{node.textContent="Предишен разговор";});
      await page.evaluate(()=>document.getElementById("nvRailNew").click());
      await dialog.waitFor({state:"hidden"});
      assert.equal(await dialog.locator(".live-voice-transcript").textContent(),"");
      await page.locator("#chatInput").fill("Запазен чернови текст");
      await menu.click();await dialog.waitFor({state:"visible"});
      assert.equal(await dialog.locator(".live-voice-transcript").textContent(),"");
      assert.deepEqual([voice,live,chat],[[],[],[]]);
      assert.equal(await page.evaluate(()=>window.__permissionCalls),0);
      if(platform==="android"){
        const browserButton=dialog.locator(".plain-dictation-browser");
        assert.match(await browserButton.innerText(),/0 единици/u);
        await page.evaluate(()=>{window.__holdRecognition=true;});
        await browserButton.click();await dialog.locator(".plain-dictation-stop").waitFor({state:"visible"});
        await page.evaluate(()=>document.getElementById("nvRailNew").click());
        await dialog.waitFor({state:"hidden"});
        assert.ok(await page.evaluate(()=>window.__recognitionAbort)>0);
        await page.evaluate(()=>{window.__holdRecognition=false;});
        await page.locator("#chatInput").fill("Запазен чернови текст");
        await menu.click();await browserButton.click();
        await page.waitForFunction(()=>document.querySelector("#chatInput")?.value.includes("Синтетична браузърна диктовка"));
        assert.deepEqual([voice,live,chat],[[],[],[]]);
      }else{
        const server=dialog.locator(".plain-dictation-server"),stop=dialog.locator(".plain-dictation-stop");
        if(role==="member")assert.match(await server.innerText(),/1 единица/u);
        else assert.doesNotMatch(await server.innerText(),/1 единица/u);
        await page.evaluate(()=>{window.__denyMic=true;});
        await server.click();
        await dialog.getByText("Достъпът до микрофона е отказан.",{exact:false}).waitFor();
        assert.equal(voice.length,0);
        await page.evaluate(()=>{window.__denyMic=false;window.__holdMic=true;});
        const tracksBefore=await page.evaluate(()=>window.__stopTrack);
        await server.click();await page.waitForFunction(()=>typeof window.__releaseMic==="function");
        await dialog.locator(".share-close").click();
        await page.evaluate(()=>{window.__holdMic=false;window.__releaseMic();});
        await page.waitForFunction(before=>window.__stopTrack>before,tracksBefore);
        assert.equal(voice.length,0);
        await menu.click();await server.click();await stop.waitFor({state:"visible"});
        const tracksBeforeChange=await page.evaluate(()=>window.__stopTrack);
        await page.evaluate(()=>document.getElementById("nvRailNew").click());
        await dialog.waitFor({state:"hidden"});
        assert.ok(await page.evaluate(()=>window.__stopTrack)>tracksBeforeChange);
        assert.equal(voice.length,0);
        await page.locator("#chatInput").fill("Запазен чернови текст");
        await menu.click();await server.click();await stop.waitFor({state:"visible"});
        assert.equal(voice.length,0);
        await dialog.locator(".plain-dictation-cancel").click();
        assert.equal(voice.length,0);assert.ok(await page.evaluate(()=>window.__stopTrack)>0);
        await server.click();await stop.waitFor({state:"visible"});await stop.click();
        await page.waitForFunction(()=>document.querySelector("#chatInput")?.value.includes("Синтетичен сървърен текст"));
        assert.equal(voice.length,1);assert.equal(voice[0].mimeType,"audio/mp4");
        // After explicit stop, a late result must not alter a closed dialog/draft.
        const oldDraft=await page.locator("#chatInput").inputValue();
        let release;holdResponse=new Promise(resolve=>{release=resolve});
        const settled=new Promise(resolve=>{responseSettled=resolve;});
        await menu.click();await server.click();await stop.waitFor({state:"visible"});
        const pending=page.waitForRequest(req=>req.url().includes("/api/voice/transcribe"));await stop.click();await pending;
        await dialog.locator(".share-close").click();release();holdResponse=null;
        await settled;responseSettled=null;
        await dialog.waitFor({state:"hidden"});
        assert.equal(await page.locator("#chatInput").inputValue(),oldDraft);
        // A stale account before microphone access is rejected by the
        // explicit session preflight, without asking for permission.
        currentIdentity={...identity,id:"preflight-other",memoryOwnerId:"fixture:preflight-other",role:role==="owner"?"member":"owner"};
        const permissionBefore=await page.evaluate(()=>window.__permissionCalls);
        await menu.click();await server.click();
        await dialog.getByText("Профилът за диктовката е променен. Обнови страницата.").waitFor();
        assert.equal(await page.evaluate(()=>window.__permissionCalls),permissionBefore);
        currentIdentity=identity;await dialog.locator(".share-close").click();
        // Same cookie changed after starting, without a storage event: new
        // server submit carries original binding and must be rejected.
        await menu.click();await server.click();await stop.waitFor({state:"visible"});
        currentIdentity={...identity,id:"other",memoryOwnerId:"fixture:other",role:role==="owner"?"member":"owner"};
        await stop.click();
        await dialog.getByText("Профилът за диктовката е променен. Обнови страницата.").waitFor();
        assert.equal(voice.at(-1).expectedVoiceBinding,voiceRequestBinding(identity));
        assert.equal(await page.locator("#chatInput").inputValue(),oldDraft);
        currentIdentity=identity;
        await dialog.locator(".share-close").click();
      }
      // A late Live token or microphone permission must not create a socket
      // or resume capture after Close. Provider responses are synthetic only.
      let releaseToken;holdLiveToken=new Promise(resolve=>{releaseToken=resolve});
      let settledToken=new Promise(resolve=>{liveSettled=resolve});
      await menu.click();
      const micBefore=await page.evaluate(()=>window.__permissionCalls);
      const tokenRequest=page.waitForRequest(req=>req.url().includes("/api/live/token"));
      await dialog.locator(".live-voice-start").click();await tokenRequest;
      await dialog.locator(".share-close").click();releaseToken();holdLiveToken=null;await settledToken;liveSettled=null;
      assert.equal(await page.evaluate(()=>window.__permissionCalls),micBefore);
      assert.equal(await page.evaluate(()=>window.__wsCalls),0);
      await page.evaluate(()=>{window.__holdMic=true;window.__releaseMic=null;});
      await menu.click();await dialog.locator(".live-voice-start").click();
      await page.waitForFunction(()=>typeof window.__releaseMic==="function");
      const tracksBeforeLiveClose=await page.evaluate(()=>window.__stopTrack);
      await dialog.locator(".share-close").click();
      await page.evaluate(()=>{window.__holdMic=false;window.__releaseMic();});
      await page.waitForFunction(before=>window.__stopTrack>before,tracksBeforeLiveClose);
      assert.equal(await page.evaluate(()=>window.__wsCalls),0);
      assert.match(await page.locator("#chatInput").inputValue(),/^Запазен чернови текст/u);
      assert.equal(live.length,2);assert.deepEqual(chat,[]);
      if(role==="member"&&platform==="ios"){
        // A real second tab on the same origin signs in as a different
        // synthetic account: the storage event immediately fences old capture.
        await menu.click();await dialog.locator(".plain-dictation-server").click();
        await dialog.locator(".plain-dictation-stop").waitFor({state:"visible"});
        await dialog.locator(".live-voice-transcript").evaluate(node=>{node.textContent="Частен Live текст от стария профил";});
        const previousTracks=await page.evaluate(()=>window.__stopTrack),previousRequests=voice.length;
        const other=await page.context().newPage();
        try{
          const otherIdentity={...identity,id:"other-tab",memoryOwnerId:"fixture:other-tab",role:"owner"};
          await other.route("**/*",route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
          await other.route("**/api/auth/session",route=>route.fulfill({json:{configured:true,registrationEnabled:true,authProvider:"identity-platform",authenticated:true,user:sessionUser(otherIdentity)}}));
          await other.goto(fixture.origin+"/?lang=bg");await other.locator("#chatInput").waitFor({state:"visible"});
          await dialog.waitFor({state:"hidden"});
          assert.ok(await page.evaluate(()=>window.__stopTrack)>previousTracks);
          assert.equal(voice.length,previousRequests);
          assert.equal(await dialog.locator(".live-voice-transcript").textContent(),"");
        }finally{await other.close();}
      }
      console.log("PASS",role,platform,"one visible voice menu, explicit dictation, permission/cancel, draft preserved, no Live/chat auto-send; fenced explicitly mocked Live close races");
    }finally{await context.close();}
  }
}finally{await browser.close();await new Promise(resolve=>fixture.server.close(resolve));}
