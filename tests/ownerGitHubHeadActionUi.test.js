import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const [app, center] = await Promise.all([
  readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  readFile(new URL("../public/work-center.js", import.meta.url), "utf8"),
]);
const prompt = "Провери GitHub и кажи последния слят PR и SHA на main.";
const slice = (from, to) => {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} … ${to}`);
  return app.slice(start, end);
};

function chatPage(t, { role = "owner", host = "cloudaicore.com", busy = false, hidden = false, status = 200 } = {}) {
  const { window } = new JSDOM(`<body data-user-role="${role}"><main id="shell"><textarea>Незаписана чернова</textarea><div id="messages"></div></main></body>`, { url: `https://${host}/owner` });
  t.after(() => window.close());
  const document = window.document;
  const elements = { appShell: document.getElementById("shell"), chatInput: document.querySelector("textarea"), chatMessages: document.getElementById("messages") };
  elements.appShell.hidden = hidden;
  const image = { mimeType: "image/png", data: "fixture-image" };
  const state = { authenticatedUser: role ? { role } : null, chatBusy: busy, councilMode: true, sessionId: "fixture-session", pendingImage: image, recentConversationMessages: [{ role:"user",content:"private draft context" }], talkMode: false };
  const requests = [], workSideEffects = [], received = [];
  const global = {
    location: window.location,
    SynchronWorkMode: {
      getRequestPayload: () => { workSideEffects.push("context"); return {mode:"work",workContext:{project:{id:"draft-project"}}}; },
      flushProjectContext: () => workSideEffects.push("flush"),
      onDone: (_data, sent) => { if (sent.mode !== "chat") workSideEffects.push("done"); },
      onTask: () => workSideEffects.push("task"), onError: () => workSideEffects.push("error"),
    },
    SynchronUi: { chatModel: () => { workSideEffects.push("model"); return "claude"; }, assistant: () => {workSideEffects.push("assistant"); return "secretary";} },
    NovariumWorkspace:{getContext:()=>{workSideEffects.push("workspace"); return {open:true};}},
    matchMedia: () => ({matches:true}),
  };
  const fetch = async (url, opts) => {
    requests.push({url,body:JSON.parse(opts.body)});
    if (status !== 200) return Response.json({error:"Достъпът е отказан"},{status});
    return new Response('event: task\ndata: {"step":1,"message":"Четене"}\n\nevent: token\ndata: {"token":"Проверен PR #913"}\n\nevent: done\ndata: {"ok":true,"mode":"verified-tool-output","task":{"status":"completed","verified":true}}\n\n',{headers:{"Content-Type":"text/event-stream"}});
  };
  const run = new Function("document","globalThis","state","elements","fetch","workSideEffects","received", `
    const chatLocale = {language:"bg"};
    const chatText = x => x;
    const setCouncilMode = x => {state.councilMode=x;};
    const conversationWindow = () => {workSideEffects.push("history"); return [...state.recentConversationMessages];};
    const latestMediaCard = () => {workSideEffects.push("media"); return null;};
    const appendMessage = (role, text, image) => {received.push({role,text,image}); const node=document.createElement("div"); node.className="user-turn"; elements.chatMessages.append(node); return node;};
    const preserveUnresolvedVideoTurn = () => {};
    const restrictPrivateRepositoryTurn = () => {};
    const rememberConversationMessage = (role, content) => {const e={role,content};state.recentConversationMessages.push(e);return e;};
    const resizeChatInput = () => {};
    const clearPendingImage = () => {state.pendingImage=null;};
    const logAction = () => {};
    const showTypingIndicator = () => {};
    const setChatBusy = b => {state.chatBusy=b;};
    const removeTypingIndicator = () => {};
    const updateTaskIndicator = () => {};
    const scrollChatToBottom = () => false;
    const createAssistantTurn = () => {const turn=document.createElement("div"), message=document.createElement("div"),actions=document.createElement("div");turn.className="assistant-turn"; turn.append(message,actions);elements.chatMessages.append(turn);return {turn,message,actions};};
    const renderAgentText = (node,text) => {node.textContent=text;};
    const renderPrivateRepositoryText = renderAgentText;
    const noop = () => {};
    const showAiResponseSource=noop, showAnswerSources=noop, offerTodos=noop, showMemoryCandidates=noop, showNextStep=noop, showMediaProposals=noop, showConversationPersistenceWarning=noop, stopTalkMode=noop, showCouncilColumns=noop, showCouncilExecutionAction=noop, loadConversations=async()=>{};
    const console = {error:()=>{}};
    ${slice("function isWorkCenterSite(","function applyAuthenticatedUser(")}
    ${slice("function canCheckGitHubHead(","globalThis.SynchronChat = {")}
    ${slice("function parseSseEvent(","// The history sent to the AI:")}
    return {checkGitHubHead,canCheckGitHubHead,sendMessage};
  `)(document,global,state,elements,fetch,workSideEffects,received);
  return {...run,elements,state,image,requests,workSideEffects,received};
}

const until = async (condition) => {
  for(let i=0;i<100&&!condition();i++) await new Promise(resolve=>setTimeout(resolve,5));
  assert.ok(condition(),"chat did not finish");
};

test("explicit owner card sends one standalone canonical read, preserves draft, image, model/work and Council selection", async t => {
  const p = chatPage(t);
  assert.equal(p.checkGitHubHead(), true);
  assert.equal(p.checkGitHubHead(), false, "second click while in flight");
  await until(()=>!p.state.chatBusy);
  assert.equal(p.requests.length,1);
  assert.deepEqual(p.requests[0],{url:"/chat/chat",body:{sessionId:"fixture-session",message:prompt,librarianTransientProtocol:1,primaryAvatar:true,language:"bg",image:null,council:false,recentHistory:[],model:"auto",mode:"chat"}});
  assert.equal(p.elements.chatInput.value,"Незаписана чернова");
  assert.equal(p.state.pendingImage,p.image);
  assert.equal(p.state.councilMode,true);
  assert.deepEqual(p.workSideEffects,[]);
  assert.match(p.elements.chatMessages.textContent,/Проверен PR #913/u);
});

test("ordinary avatar send still transmits selected model, attachment, bounded history and work context", async t => {
  const p = chatPage(t);
  p.state.councilMode = false;
  await p.sendMessage();
  assert.equal(p.requests.length, 1);
  const body = p.requests[0].body;
  assert.equal(body.message, "Незаписана чернова");
  assert.equal(body.model, "claude");
  assert.deepEqual(body.image, p.image);
  assert.deepEqual(body.recentHistory, [{role:"user",content:"private draft context"}]);
  assert.equal(body.mode, "work");
  assert.equal(body.workContext.project.id, "draft-project");
  assert.equal(body.assistant, "secretary");
  assert.deepEqual(body.workspaceContext, {open:true});
  assert.equal(p.elements.chatInput.value, "");
  assert.equal(p.state.pendingImage, null);
  assert.ok(p.workSideEffects.includes("flush"));
});

test("non-owner, consumer host, signed-out UI, and already busy never dispatch", async t => {
  for(const options of [{role:"member"},{role:""},{host:"novariumai.com"},{hidden:true},{busy:true}]) {
    const p=chatPage(t,options);
    assert.equal(p.checkGitHubHead(),false);
    await p.sendMessage({ownerGitHubHeadRead:true});
    assert.deepEqual(p.requests,[]);
  }
});

test("denied direct read does not mutate working mode, draft or Council", async t=>{
  const p=chatPage(t,{status:403});
  assert.equal(p.checkGitHubHead(),true);
  await until(()=>!p.state.chatBusy);
  assert.equal(p.requests.length,1);
  assert.match(p.received.at(-1).text,/Достъпът е отказан/u);
  assert.equal(p.state.councilMode,true);
  assert.equal(p.state.pendingImage,p.image);
  assert.equal(p.elements.chatInput.value,"Незаписана чернова");
  assert.deepEqual(p.workSideEffects,[]);
});

function centerPage(t, { owner = true, accepted = true, actionPresent = true }={}) {
  const { window }=new JSDOM('<button id="workCenterBtn"></button><aside id="dataDrawer" hidden><h2 id="dataDrawerTitle"></h2><div id="dataDrawerBody"></div></aside><div id="drawerBackdrop" hidden></div><div id="sidebar"></div><textarea id="chatInput"></textarea>',{runScripts:"outside-only"});
  t.after(()=>window.close());
  const calls=[];
  window.isOwnerWorkCenter=()=>owner;
  window.SynchronChat=actionPresent?{checkGitHubHead:(...args)=>{calls.push(args);return accepted;}}:{};
  window.fetch=async path=>({ok:true,status:200,json:async()=>path==="/health/integrations"?{tools:[{id:"github-read",configured:true,enabled:true,executable:true,healthStatus:"healthy"}]}:path==="/api/github/status"?{connected:true}:{}});
  window.setInterval=()=>123;
  window.clearInterval=()=>{};
  window.eval(center);
  return {window,calls,setOwner:x=>owner=x,query:s=>window.document.querySelector(s)};
}

test("existing owner work-center GitHub Read row has one fixed explicit action, keeps external repository link",async t=>{
  const p=centerPage(t);
  await p.window.SynchronWorkCenter.openWorkCenter();
  const button=p.query('[data-work-center-action="check-github-head"]');
  assert.ok(button);
  assert.equal(p.window.document.querySelectorAll('[data-work-center-action="check-github-head"]').length,1);
  assert.match(button.closest('li').textContent,/GitHub Read/u);
  assert.equal(button.closest('a'),null);
  assert.ok(p.query('a[href="https://github.com/radostinvgeorgiev-commits/sunchron-backend"]'));
  assert.deepEqual(p.calls,[]);
  button.click(); button.click();
  assert.deepEqual(p.calls,[[]]);
  assert.equal(p.query('#dataDrawer').hidden,true);
});

test("work-center action disappears for member or missing bridge, and refuses stale role/busy click",async t=>{
  for(const options of [{owner:false},{actionPresent:false}]) {
    const p=centerPage(t,options); await p.window.SynchronWorkCenter.openWorkCenter();
    assert.equal(p.query('[data-work-center-action="check-github-head"]'),null);
  }
  const p=centerPage(t,{accepted:false});await p.window.SynchronWorkCenter.openWorkCenter();
  const button=p.query('[data-work-center-action="check-github-head"]');
  button.click(); assert.deepEqual(p.calls,[[]]); assert.match(button.nextElementSibling.textContent,/зает/u); assert.equal(p.query('#dataDrawer').hidden,false);
  p.setOwner(false); button.click(); assert.deepEqual(p.calls,[[]]);
});
