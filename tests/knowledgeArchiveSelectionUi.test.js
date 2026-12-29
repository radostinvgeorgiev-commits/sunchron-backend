import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const app = await readFile(new URL("../public/app.js",import.meta.url),"utf8");
const slice=(from,to)=>{const a=app.indexOf(from),b=app.indexOf(to,a);assert.ok(a>=0&&b>a);return app.slice(a,b);};

test("archive selection begins empty, one explicit choice is prepared, pending list is locked and confirm is separate",async t=>{
  const {window}=new JSDOM('<div id="drawer"></div>'); t.after(()=>window.close());
  const document=window.document;
  const items=[{id:"a",text:"First visible observation",category:"fact",scope:"personal",sourceTitle:"Fixture"},{id:"b",text:"Second visible observation",category:"fact",scope:"personal",sourceTitle:"Fixture"}];
  const state={knowledgePreview:items,knowledgeImportConfirmation:null,knowledgeItems:[],sessionId:"fixture-session"};
  const elements={dataDrawerBody:document.querySelector('#drawer')};
  const calls=[];
  const fetch=async (url,opts)=>{
    const body=JSON.parse(opts.body);calls.push({url,body});
    if(body.confirmationId)return Response.json({items:[items[1]]},{status:201});
    return Response.json({code:"KNOWLEDGE_IMPORT_CONFIRMATION_REQUIRED",confirmationId:"fixture-confirm",items:body.items,confirmationPhrase:"Confirm fixture"},{status:409});
  };
  const run=new Function('document','state','elements','fetch',`
    function escapeHtml(value){const div=document.createElement('div');div.textContent=String(value??'');return div.innerHTML;}
    function renderMemoryItems(){elements.dataDrawerBody.innerHTML=renderKnowledgeImportCard();}
    function renderDrawerError(){throw Error('drawer unexpectedly replaced');}
    function logAction(){}
    ${slice("function renderKnowledgeImportCard(","function renderApprovedKnowledge(")}
    ${slice("async function prepareKnowledgeArchiveImport(","async function loadTaskRuns(")}
    renderMemoryItems();return {prepareKnowledgeArchiveImport,confirmKnowledgeArchiveImport};
  `)(document,state,elements,fetch);
  const checks=()=>Array.from(document.querySelectorAll('[data-knowledge-select]'));
  assert.equal(checks().length,2);
  assert.ok(checks().every(c=>!c.checked&&!c.disabled));
  assert.match(elements.dataDrawerBody.textContent,/Произходът на текста от архива не е потвърден/u);
  assert.match(elements.dataDrawerBody.textContent,/системни или инструментални съобщения/u);
  await run.prepareKnowledgeArchiveImport();
  assert.deepEqual(calls,[]);
  assert.match(document.querySelector('[data-knowledge-selection-status]').textContent,/Избери/u);
  assert.equal(checks().length,2);
  checks()[1].click();
  await run.prepareKnowledgeArchiveImport();
  assert.deepEqual(calls,[{url:"/memory/knowledge/import",body:{sessionId:"fixture-session",items:[items[1]]}}]);
  assert.deepEqual(state.knowledgeItems,[]);
  assert.equal(checks().length,1);assert.equal(checks()[0].dataset.knowledgeSelect,"b");
  assert.equal(checks()[0].checked,true);assert.equal(checks()[0].disabled,true);
  assert.equal(document.querySelector('[data-knowledge-prepare]'),null);
  assert.ok(document.querySelector('[data-knowledge-confirm]'));
  await run.prepareKnowledgeArchiveImport();assert.equal(calls.length,1);
  await run.confirmKnowledgeArchiveImport();
  assert.deepEqual(calls[1],{url:"/memory/knowledge/import",body:{sessionId:"fixture-session",confirmationId:"fixture-confirm"}});
  assert.deepEqual(state.knowledgeItems,[items[1]]);
});
