import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source=name=>readFileSync(new URL("../public/"+name,import.meta.url),"utf8");
test("the single visible voice menu offers explicit dictation, never auto sends chat or opens Live token",()=>{
  const html=source("index.html"),js=source("live-voice.js"),app=source("app.js"),css=source("ui-refresh.css");
  assert.equal((html.match(/id="liveVoiceMenuBtn"/gu)||[]).length,1);
  assert.match(js,/class="plain-dictation-server" hidden/u);
  assert.match(js,/class="plain-dictation-browser" hidden/u);
  const a=js.indexOf("async function submitPlain"),b=js.indexOf("const floatTo16BitPcm",a);
  const section=js.slice(a,b);
  assert.match(section,/\/api\/voice\/transcribe/u);
  assert.doesNotMatch(section,/\/api\/live\/token|sendMessage\(|sendBtn\.click/u);
  assert.match(section,/if\s*\(!active\(s\)\s*\|\|\s*!s\.approved\)/u);
  assert.match(section,/s\.approved=true/u);
  assert.match(app,/voiceOptions:\s*\(\)\s*=>/u);
  assert.match(css,/\.live-voice-dialog \.share-card[^}]*max-height/u);
});
