import assert from "node:assert/strict";
import express from "express";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createDirectMessageRouter } from "../../src/routes/directMessageRouter.js";
import { DirectMessageService, directMessageHandleForOwner, userHandleFor } from "../../src/services/directMessageService.js";
import { createLocalDocumentStore } from "../../src/services/localDocumentStore.js";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
// Exact trusted repo fixtures, loaded once before the local HTTP server
// starts. The request handlers serve only these bounded memory buffers and
// cannot perform filesystem IO or select a path based on the request.
function preloadFixtureAsset(url) {
  const maxBytes = 512 * 1024;
  const fd = openSync(url, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw Error("Unexpected static fixture size");
    const bytes = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used !== stat.size || used > maxBytes) throw Error("Static fixture changed during preload");
    return bytes.subarray(0, used);
  } finally { closeSync(fd); }
}
const communityJs = preloadFixtureAsset(new URL("../../public/community.js", import.meta.url));
const communityCss = preloadFixtureAsset(new URL("../../public/community.css", import.meta.url));
const store = createLocalDocumentStore();
let failNextMessageCommit = false, failedMessageCommits = 0;
const service = new DirectMessageService({ store: { ...store, commitOperations: async operations => {
  if (failNextMessageCommit && operations.some(op => op.collection === "synchron-direct-messages-v1" && op.id === "messages")) {
    failNextMessageCommit = false; failedMessageCommits++;
    throw Error("synthetic transport uncertainty before commit");
  }
  return store.commitOperations(operations);
} } });
const users = {
  sender: { email: "sender@synthetic.invalid", displayName: "Sender fixture", role: "member" },
  recipient: { email: "recipient@synthetic.invalid", displayName: "Recipient fixture", role: "member" },
  other: { email: "other@synthetic.invalid", displayName: "Other fixture", role: "member" },
};
let pushCalls = 0, providerCalls = 0;
const app = express();
app.use(express.json(), (req,res,next) => {
  req.owner = users[req.get("x-synthetic-profile")];
  next();
});
app.use("/api/dm", (req,res,next) => req.owner ? next() : res.sendStatus(req.get("x-synthetic-profile")==="forbidden" ? 403 : 401),
  createDirectMessageRouter({ service, rtcStore: store, env: {},
    pushService: { notifyUser: async () => { pushCalls++; return { status:"synthetic_not_sent" }; } },
    fetchImpl: async () => { providerCalls++; throw Error("external provider prohibited"); },
  }));
app.get("/community.js", (_req,res) => res.type("application/javascript").send(communityJs));
app.get("/community.css", (_req,res) => res.type("text/css").send(communityCss));
app.get("/", (req,res) => res.type("html").send(`<!doctype html><html lang="bg"><link rel="stylesheet" href="/community.css">
  <main id="appShell" data-dm-handle="${directMessageHandleForOwner(req.owner)}"><button id="activate">Synthetic allowed interaction</button><button id="panel" onclick="document.querySelector('dialog').showModal()">Other screen</button><button id="chat" onclick="document.dispatchEvent(new CustomEvent('novarium:dm'))">Chat</button><button id="signout" onclick="document.dispatchEvent(new CustomEvent('novarium:signed-out'))">Sign out fixture</button></main>
  <dialog><p>Other app screen fixture</p><button id="modal-close" onclick="this.parentNode.close()">Close</button></dialog>
  <script src="/community.js"></script><script>document.dispatchEvent(new CustomEvent("novarium:signed-in",{detail:{dmHandle:document.getElementById("appShell").dataset.dmHandle}}));</script></html>`));
const server = await new Promise(resolve => { const s = app.listen(0,"127.0.0.1",()=>resolve(s)); });
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args:["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=user-gesture-required"] });
const contexts = [];
const errors = [], external = [];
async function open(profile, width, blockAudio = false, firstDmAs = null) {
  const ctx = await browser.newContext({ viewport:{width,height:740}, extraHTTPHeaders:{"x-synthetic-profile":profile}, serviceWorkers:"block" });
  contexts.push(ctx);
  let switched = false;
  await ctx.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(route.request().url()); return route.abort(); }
    if (!switched && firstDmAs && url.pathname === "/api/dm" && route.request().method()==="GET") {
      // The A shell was already issued by the server, but before its first
      // DM request is actually sent another tab switches its auth cookie B.
      switched = true;
      await ctx.setExtraHTTPHeaders({"x-synthetic-profile":firstDmAs});
      return route.continue({headers:{...route.request().headers(),"x-synthetic-profile":firstDmAs}});
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(blockAudio => {
    window.audioEvidence = { contexts:0, played:0, state:"unavailable", gains:[] };
    if (blockAudio) { window.AudioContext = undefined; window.webkitAudioContext = undefined; return; }
    const Real = window.AudioContext || window.webkitAudioContext;
    if (!Real) return;
    const wrapped = class extends Real {
      constructor(...args) {
        super(...args); window.audioEvidence.contexts++;
        window.audioEvidence.state = this.state;
        this.addEventListener("statechange", () => { window.audioEvidence.state = this.state; });
      }
      createOscillator() {
        const osc = super.createOscillator(), start = osc.start.bind(osc);
        osc.start = (...args) => { window.audioEvidence.played++; return start(...args); };
        return osc;
      }
      createGain() {
        // Record the actual AudioParam envelope applied by the page while
        // still exercising the real browser gain node (no external audio).
        const node = super.createGain(), schedule = [];
        window.audioEvidence.gains.push(schedule);
        for (const method of ["setValueAtTime", "exponentialRampToValueAtTime"]) {
          const real = node.gain[method].bind(node.gain);
          node.gain[method] = (value, at) => { schedule.push({method,value,at}); return real(value,at); };
        }
        return node;
      }
    };
    window.AudioContext = wrapped;
  }, blockAudio);
  await page.goto(origin);
  page.firstDmSwitched = () => switched;
  return page;
}
const post = (page, endpoint, data) => page.evaluate(async ({endpoint,data}) => {
  const res = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  return {status:res.status,json:await res.json()};
}, {endpoint,data});
const h = (p) => userHandleFor(users[p].email);
try {
  const sender = await open("sender",1280), receiver = await open("recipient",390);
  const banner = receiver.locator(".dm-incoming-banner");
  // Let the first authenticated read establish its baseline.
  await receiver.waitForTimeout(1000);
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:"Fresh synthetic message"})).status,201);
  // A later outgoing reply masks the newest inbound in the old thread schema.
  assert.equal((await post(receiver,"/api/dm",{to:h("sender"),body:"Later synthetic outgoing"})).status,201);
  await banner.getByText("Fresh synthetic message",{exact:true}).waitFor({timeout:12000});
  assert.equal((await receiver.evaluate(()=>window.audioEvidence)).played,0);
  assert.deepEqual((await receiver.evaluate(()=>window.audioEvidence)).gains,[]);
  await banner.locator(".dm-alert-sound").click();
  await receiver.waitForFunction(()=>window.audioEvidence.played===1);
  assert.equal((await receiver.evaluate(()=>window.audioEvidence)).contexts,1);
  const pingEnvelope = (await receiver.evaluate(()=>window.audioEvidence)).gains[0];
  const checkEnvelope = (schedule, peak, duration) => {
    assert.deepEqual(schedule.map(v=>v.method), ["setValueAtTime","exponentialRampToValueAtTime","setValueAtTime","exponentialRampToValueAtTime"]);
    assert.deepEqual(schedule.map(v=>v.value), [0.001,peak,peak,0.001]);
    const timings=schedule.map(v=>v.at-schedule[0].at);
    for(const [index,expected] of [0,0.015,0.085,duration].entries()) assert.ok(Math.abs(timings[index]-expected)<0.00001);
  };
  checkEnvelope(pingEnvelope,0.12,0.22);
  await banner.locator(".dm-dismiss-msg").click();
  console.log("PASS masked inbound visible without autoplay; explicit sound gesture starts real shared AudioContext");
  await receiver.locator("#panel").click();
  await receiver.locator("dialog").waitFor();
  // Forged invitation without room must never ring. Real synthetic offer
  // has no SDP/media network activity: actual private RTC route stores it.
  const room = "nv2_foreground_signal_fixture";
  assert.equal((await post(sender,`/api/dm/rtc/${room}`,{type:"offer",payload:{type:"offer",sdp:"v=0\r\nsynthetic-only\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},peer:h("recipient")})).status,200);
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:`Call nvcall://${room}?video=1`})).status,201);
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:"Message after call"})).status,201);
  assert.equal((await post(receiver,"/api/dm",{to:h("sender"),body:"Another outgoing reply"})).status,201);
  await banner.locator(".dm-accept-call").waitFor({timeout:12000});
  assert.equal(await banner.locator(".dm-banner-title").innerText(),"Входящо видеообаждане от Sender fixture");
  await receiver.waitForFunction(()=>window.audioEvidence.played>1);
  const ringEnvelope = (await receiver.evaluate(()=>window.audioEvidence)).gains.find(schedule=>schedule.some(v=>v.value===0.18));
  assert.ok(ringEnvelope);
  checkEnvelope(ringEnvelope,0.18,0.45);
  assert.equal(await banner.evaluate(node=>document.elementFromPoint(node.getBoundingClientRect().x+20,node.getBoundingClientRect().y+20)?.closest(".dm-incoming-banner")===node),true);
  // Click is deliberately real; native modal must not trap the banner.
  await banner.locator(".dm-decline-call").click({timeout:5000});
  await sender.waitForTimeout(300);
  const ended = await sender.evaluate(async room=> (await fetch("/api/dm/rtc/"+room)).json(),room);
  assert.equal(ended.ended,true);
  await receiver.locator("#modal-close").click();
  console.log("PASS live verified invite not masked by text/outgoing; banner on other modal screen, real ring oscillator, actual Decline");
  await banner.getByText("Message after call",{exact:true}).waitFor({timeout:12000});
  await banner.locator(".dm-dismiss-msg").click();
  const count = (await receiver.evaluate(()=>window.audioEvidence)).played;
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:"Forged nvcall://nv2_no_offer?video=1"})).status,201);
  await receiver.waitForTimeout(8000);
  assert.equal(await banner.locator(".dm-accept-call").count(),0);
  assert.equal((await receiver.evaluate(()=>window.audioEvidence)).played,count);
  console.log("PASS forged or ended room never rings; repeated poll does not play duplicate");
  // The actual user report is in an already open DM room, with a call
  // invitation followed by a newer outgoing item. Exercise that exact UI.
  await receiver.locator("#chat").click();
  await receiver.locator(`.dm-directory-row[data-peer="${h("sender")}"]`).click({timeout:8000});
  await receiver.locator(".dm-room-view").waitFor({state:"visible"});
  // Actual composer, actual CAS service and a deliberately uncertain write.
  // The pending draft stays; no fake sent status, provider or repeat attempt.
  const beforeFailedPush = pushCalls;
  failNextMessageCommit = true;
  await receiver.locator(".dm-composer [name=body]").fill("Synthetic uncertain draft");
  await receiver.locator(".dm-composer .dm-send").click();
  await receiver.locator(".dm-status").getByText("Записът не е потвърден. Провери разговора, преди да повториш.", { exact:true }).waitFor({timeout:8000});
  assert.equal(await receiver.locator(".dm-composer [name=body]").inputValue(),"Synthetic uncertain draft");
  assert.equal(failedMessageCommits,1); assert.equal(pushCalls,beforeFailedPush);
  assert.equal((await service.listMessages(users.recipient,h("sender"))).some(m=>m.body==="Synthetic uncertain draft"),false);
  await receiver.locator(".dm-composer [name=body]").fill("");
  console.log("PASS uncertain DM commit preserves actual composer draft and warning; no repeat or push");
  // A malformed success response also cannot clear the draft or claim sent.
  const malformedResponse = async route => route.request().method() === "POST"
    ? route.fulfill({ status:201, contentType:"application/json", body:"null" }) : route.fallback();
  await receiver.route("**/api/dm", malformedResponse);
  await receiver.locator(".dm-composer [name=body]").fill("Synthetic malformed receipt draft");
  await receiver.locator(".dm-composer .dm-send").click();
  await receiver.locator(".dm-status").getByText("Записът не е потвърден. Провери разговора, преди да повториш.", { exact:true }).waitFor({timeout:8000});
  assert.equal(await receiver.locator(".dm-composer [name=body]").inputValue(),"Synthetic malformed receipt draft");
  assert.equal(pushCalls,beforeFailedPush);
  await receiver.unroute("**/api/dm",malformedResponse);
  await receiver.locator(".dm-composer [name=body]").fill("");
  console.log("PASS malformed successful HTTP DM response cannot claim sent or clear draft");
  const composerBody = receiver.locator(".dm-composer [name=body]");
  const composerFile = receiver.locator(".dm-composer [name=file]");
  const uncertainStatus = receiver.locator(".dm-status").getByText("Записът не е потвърден. Провери разговора, преди да повториш.", {exact:true});
  // Use the actual mounted server projection as the schema reference, but
  // fabricate only the response locally; no extra send/commit/provider occurs.
  const baseline = (await service.listMessages(users.recipient,h("sender"))).find(m=>m.isMine);
  assert.ok(baseline);
  const draftText = "Synthetic exact receipt draft";
  const fileFixture = {name:"  fixture.txt",mimeType:"text/plain",buffer:Buffer.from("synthetic attachment")};
  const attachment = {name:"fixture.txt",mimeType:"text/plain",dataUrl:"data:text/plain;base64,"+fileFixture.buffer.toString("base64")};
  const nominal = {...baseline,body:draftText,attachment};
  const invalidReceipts = [
    {label:"id-only",status:201, json:{message:{id:"unverified"}}},
    {label:"wrong recipient",status:201,json:{message:{...nominal,to:h("other")}}},
    {label:"wrong body",status:201,json:{message:{...nominal,body:"different"}}},
    {label:"wrong attachment",status:201,json:{message:{...nominal,attachment:{...attachment,dataUrl:"data:text/plain;base64,ZmFrZQ=="}}}},
    {label:"wrong sender",status:201,json:{message:{...nominal,from:h("other")}}},
    {label:"wrong isMine",status:201,json:{message:{...nominal,isMine:false}}},
    {label:"wrong success status",status:200,json:{message:nominal}},
    {label:"408 non-JSON",status:408,contentType:"text/plain",body:"timeout"},
    {label:"502 non-JSON",status:502,contentType:"text/plain",body:"gateway"},
  ];
  await composerBody.fill(draftText);
  await composerFile.setInputFiles(fileFixture);
  for (const {label,...receipt} of invalidReceipts) {
    let calls=0;
    const intercept = async route => {
      if(route.request().method()!=="POST")return route.fallback();
      calls++;return route.fulfill(receipt);
    };
    await receiver.route("**/api/dm",intercept);
    await receiver.locator(".dm-composer .dm-send").click();
    await uncertainStatus.waitFor({timeout:8000});
    assert.equal(await composerBody.inputValue(),draftText,label);
    assert.equal(await receiver.locator(".dm-file-name").innerText(),fileFixture.name.trim(),label);
    assert.equal(calls,1,label);assert.equal(pushCalls,beforeFailedPush,label);
    await receiver.unroute("**/api/dm",intercept);
  }
  console.log("PASS id-only, wrong account/body/attachment/status and transport-like HTTP receipts preserve actual text and attachment draft without repeat");
  // The actual normalized attachment (leading spaces in filename) must
  // still send and clear the draft with a genuine HTTP201.
  await receiver.locator(".dm-composer .dm-send").click();
  await receiver.waitForFunction(()=>document.querySelector(".dm-composer [name=body]").value==="" && document.querySelector(".dm-attachment-preview").hidden);
  assert.equal(pushCalls,beforeFailedPush+1);
  const actualSent=(await service.listMessages(users.recipient,h("sender"))).find(m=>m.body===draftText);
  assert.deepEqual(actualSent.attachment,attachment);
  console.log("PASS actual mounted HTTP201 matches normalized attachment and exact draft, clears only verified send");
  const reactButton=receiver.locator(`[data-message-id="${actualSent.id}"] button[data-emoji="❤️"]`);
  await reactButton.waitFor({timeout:8000});
  for (const badReaction of [
    {...actualSent,id:baseline.id},
    {id:actualSent.id},
    {id:actualSent.id,participants:[h("recipient")],isMine:false,reactions:{"❤️":[h("recipient")]}},
    {...actualSent,participants:[h("recipient")],reactions:{"❤️":[h("recipient")]}},
    {...actualSent,reactions:{"❤️":[h("other")]}},
    {...actualSent,attachment:{name:"invalid",mimeType:"text/plain",dataUrl:"not-a-data-url"},reactions:{"❤️":[h("recipient")]}},
  ]) {
    let reactionRequests=0;
    const wrongReaction= async route=>{
      reactionRequests++;return route.fulfill({status:200,json:{message:badReaction}});
    };
    await receiver.route(`**/api/dm/${actualSent.id}/react`,wrongReaction);
    // Reset only the fixture's already-observed warning so this click
    // must independently render a new uncertainty warning.
    await receiver.locator(".dm-status").evaluate(node=>node.textContent="");
    const reactionResponse=receiver.waitForResponse(response=>response.url().endsWith(`/api/dm/${actualSent.id}/react`)&&response.request().method()==="POST");
    await reactButton.click();
    await reactionResponse;
    await uncertainStatus.waitFor({timeout:8000});
    assert.equal(reactionRequests,1);
    assert.deepEqual((await service.listMessages(users.recipient,h("sender"))).find(m=>m.id===actualSent.id).reactions,{});
    await receiver.unroute(`**/api/dm/${actualSent.id}/react`,wrongReaction);
  }
  console.log("PASS malformed or mismatched reaction receipt is uncertain and never repeated");
  await reactButton.click();
  await receiver.waitForFunction(id=>document.querySelector(`[data-message-id="${id}"] button[data-emoji="❤️"]`)?.textContent==="❤️ 1",actualSent.id);
  assert.deepEqual((await service.listMessages(users.recipient,h("sender"))).find(m=>m.id===actualSent.id).reactions["❤️"],[h("recipient")]);
  console.log("PASS actual mounted HTTP200 exact reaction still succeeds");
  const legacyRecord = await store.get("synchron-direct-messages-v1","messages");
  await store.set("synchron-direct-messages-v1","messages",{...legacyRecord.data,items:[...legacyRecord.data.items,{
    ...legacyRecord.data.items.find(m=>m.id===actualSent.id),id:"legacy-fixture-id",body:"Synthetic legacy receipt",reactions:{},
  }]});
  const legacyReaction=receiver.locator('[data-message-id="legacy-fixture-id"] button[data-emoji="👍"]');
  await legacyReaction.click({timeout:12000});
  await receiver.waitForFunction(()=>document.querySelector('[data-message-id="legacy-fixture-id"] button[data-emoji="👍"]')?.textContent==="👍 1");
  assert.deepEqual((await service.listMessages(users.recipient,h("sender"))).find(m=>m.id==="legacy-fixture-id").reactions["👍"],[h("recipient")]);
  console.log("PASS actual legacy non-UUID target with full server projection still reacts");
  const activeRoom = "nv2_foreground_active_thread";
  const beforeRoomRing = (await receiver.evaluate(()=>window.audioEvidence)).played;
  assert.equal((await post(sender,`/api/dm/rtc/${activeRoom}`,{type:"offer",payload:{type:"offer",sdp:"v=0\r\nsynthetic-only\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},peer:h("recipient")})).status,200);
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:`Call nvcall://${activeRoom}?video=0`})).status,201);
  assert.equal((await post(receiver,"/api/dm",{to:h("sender"),body:"Outgoing while thread open"})).status,201);
  await banner.locator(".dm-accept-call").waitFor({timeout:12000});
  await receiver.waitForFunction(count=>window.audioEvidence.played>count,beforeRoomRing);
  assert.equal(await receiver.locator(".dm-room-view").isVisible(),true);
  assert.equal(await banner.locator(".dm-banner-title").innerText(),"Входящо обаждане от Sender fixture");
  await banner.locator(".dm-decline-call").click({timeout:5000});
  const beforePing = (await receiver.evaluate(()=>window.audioEvidence)).played;
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:"Message while thread open"})).status,201);
  await receiver.waitForFunction(count=>window.audioEvidence.played>count,beforePing,{timeout:12000});
  await receiver.locator(".dm-messages").getByText("Message while thread open",{exact:false}).first().waitFor({timeout:12000});
  assert.equal(await receiver.evaluate(()=>window.audioEvidence.contexts),1);
  assert.equal(await receiver.evaluate(()=>window.audioEvidence.played),beforePing+1);
  console.log("PASS open recipient DM thread: masked incoming audio call rings visibly, ordinary message pings once using existing context");
  await receiver.locator(".community-topbar .share-close").click();
  await receiver.locator("#signout").click();
  assert.equal(await banner.isVisible(),false);
  await receiver.waitForFunction(()=>window.audioEvidence.state==="closed");
  const stoppedAudio=await receiver.evaluate(()=>window.audioEvidence);
  assert.ok(stoppedAudio.gains.length>1);
  assert.ok(stoppedAudio.gains.flat().every(v=>v.value<=0.18 && v.value>=0.001));
  await receiver.waitForTimeout(1600); // exceeds the unchanged 1400ms ring period
  assert.equal(await receiver.evaluate(()=>window.audioEvidence.played),stoppedAudio.played);
  console.log("PASS modest bounded actual gain envelopes for ring/ping; no pre-gesture tone and no tone after shutdown");
  const swapped = await open("recipient",1280);
  await swapped.waitForTimeout(1000);
  await swapped.locator("#activate").click();
  await swapped.waitForFunction(()=>window.audioEvidence.state==="running");
  await swapped.context().setExtraHTTPHeaders({"x-synthetic-profile":"sender"});
  await swapped.waitForFunction(()=>window.audioEvidence.state==="closed",null,{timeout:12000});
  assert.equal(await swapped.locator(".dm-incoming-banner").isVisible(),false);
  assert.equal(await swapped.evaluate(()=>window.audioEvidence.played),0);
  console.log("PASS changed authenticated recipient fences stale page, clears audio and banner");

  // Multiple incoming peers in a single poll while audio is unavailable:
  // dismiss one visual notification, then the second must still be there.
  const queued = await open("recipient",390,true);
  const other = await open("other",1280);
  await queued.bringToFront();
  await queued.waitForTimeout(1000);
  await post(sender,"/api/dm",{to:h("recipient"),body:"Queue first peer"});
  await post(other,"/api/dm",{to:h("recipient"),body:"Queue second peer"});
  const queueBanner=queued.locator(".dm-incoming-banner");
  await queueBanner.locator(".dm-banner-preview").waitFor({timeout:12000});
  const first=await queueBanner.locator(".dm-banner-preview").innerText();
  assert.ok(["Queue first peer","Queue second peer"].includes(first));
  assert.equal(await queueBanner.locator(".dm-alert-sound").isVisible(),true);
  await queueBanner.locator(".dm-dismiss-msg").click();
  const second=await queueBanner.locator(".dm-banner-preview").innerText();
  assert.ok(["Queue first peer","Queue second peer"].includes(second));
  assert.notEqual(first,second);
  assert.equal(await queueBanner.locator(".dm-alert-sound").isVisible(),true);
  await queueBanner.locator(".dm-dismiss-msg").click();
  assert.equal(await queueBanner.isVisible(),false);
  assert.equal(await queued.evaluate(()=>window.audioEvidence.played),0);
  console.log("PASS two different peers in one poll, blocked audio: both visual alerts shown once without overwriting");

  // Remote logout/forbidden can happen in another tab without local
  // signed-out event. Server denial, not just local button, clears private
  // banners and audio. First use an actual ringing call, then a DM preview.
  const denied=await open("recipient",390);
  await denied.waitForTimeout(1000);
  await denied.locator("#activate").click();
  const deniedRoom="nv2_foreground_remote_logout";
  assert.equal((await post(sender,`/api/dm/rtc/${deniedRoom}`,{type:"offer",payload:{type:"offer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},peer:h("recipient")})).status,200);
  assert.equal((await post(sender,"/api/dm",{to:h("recipient"),body:`Call nvcall://${deniedRoom}?video=0`})).status,201);
  await denied.locator(".dm-accept-call").waitFor({timeout:12000});
  await denied.waitForFunction(()=>window.audioEvidence.played>0);
  await denied.context().setExtraHTTPHeaders({"x-synthetic-profile":"anonymous"});
  await denied.waitForFunction(()=>window.audioEvidence.state==="closed",null,{timeout:12000});
  assert.equal(await denied.locator(".dm-incoming-banner").isVisible(),false);
  console.log("PASS remote session 401 clears active private ringing and closes audio");
  // End the synthetic offer from its own sender; no post from denied user.
  await post(sender,`/api/dm/rtc/${deniedRoom}`,{type:"hangup",payload:{}});
  const forbidden=await open("recipient",390,true);
  await forbidden.waitForTimeout(1000);
  await post(other,"/api/dm",{to:h("recipient"),body:"Private preview fixture"});
  await forbidden.locator(".dm-incoming-banner").getByText("Private preview fixture",{exact:true}).waitFor({timeout:12000});
  await forbidden.context().setExtraHTTPHeaders({"x-synthetic-profile":"forbidden"});
  await forbidden.locator(".dm-incoming-banner").waitFor({state:"hidden",timeout:12000});
  assert.equal(await forbidden.locator(".dm-banner-preview").count(),0);
  console.log("PASS remote session 403 clears visible private preview");

  // A verified A shell, but actual first DM response belongs to B. Seed
  // a fresh B call, which would otherwise ring immediately even on first poll.
  const firstRoom="nv2_foreground_first_poll_switch";
  assert.equal((await post(other,`/api/dm/rtc/${firstRoom}`,{type:"offer",payload:{type:"offer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},peer:h("sender")})).status,200);
  assert.equal((await post(other,"/api/dm",{to:h("sender"),body:`Call nvcall://${firstRoom}?video=0`})).status,201);
  const staleFirst=await open("recipient",390,false,"sender");
  await staleFirst.waitForTimeout(10000);
  assert.equal(staleFirst.firstDmSwitched(),true);
  assert.equal(await staleFirst.locator("#appShell").getAttribute("data-dm-handle"),h("recipient"));
  assert.equal(await staleFirst.locator(".dm-incoming-banner").isVisible(),false);
  assert.equal(await staleFirst.evaluate(()=>window.audioEvidence.played),0);
  // A fresh correctly authenticated B shell can display the same live offer.
  const freshB=await open("sender",390);
  await freshB.locator(".dm-accept-call").waitFor({timeout:12000});
  assert.equal(await freshB.locator(".dm-banner-title").innerText(),"Входящо обаждане от Other fixture");
  await freshB.locator(".dm-decline-call").click();
  console.log("PASS first poll A→B refuses B's fresh private call; fresh verified B shell receives it");
  assert.equal(providerCalls,0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);
  console.log(`PASS signout clears signal; zero external/provider calls, synthetic push stub only (${pushCalls})`);
} finally {
  await Promise.all(contexts.map(c=>c.close()));
  await browser.close(); await new Promise(resolve=>server.close(resolve));
}
