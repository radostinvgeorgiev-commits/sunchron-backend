import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

for (const [scriptName, button, firstPath] of [
  ["google-drive.js","googleDriveBtn","/api/google/status"],
  ["google-apps.js","gmailBtn","/api/google/gmail/messages?limit=15"],
]) {
  test(`${scriptName}: pending connection offers explicit sign-in retry without consent or navigation`, async () => {
    const script = await readFile(new URL(`../public/${scriptName}`,import.meta.url),"utf8");
    const dom = new JSDOM(`<aside id="sidebar"></aside>
      <button id="googleDriveBtn"></button><button id="gmailBtn"></button>
      <button id="googleCalendarBtn"></button><button id="googleMapsBtn"></button>
      <div id="drawerBackdrop" hidden></div>
      <section id="dataDrawer" hidden><h2 id="dataDrawerTitle"></h2><div id="dataDrawerBody"></div></section>`,
      {url:"https://novariumai.com/",runScripts:"outside-only"});
    const sent=[];
    dom.window.fetch=async(path)=>{
      sent.push(path);
      if(path==="/api/google/status")return Response.json({connected:false,connectionState:"pending",canRestore:false});
      return Response.json({code:"NOT_CONNECTED",error:"Google не е свързан."},{status:401});
    };
    dom.window.eval(script);
    dom.window.document.getElementById(button).click();
    await new Promise((resolve)=>setTimeout(resolve,30));
    const retry=dom.window.document.getElementById("retryGoogleSignIn");
    assert.ok(retry);
    assert.equal(retry.getAttribute("href"),"/api/auth/google/start");
    assert.match(retry.textContent,/Влез отново с Google/u);
    assert.equal(sent[0],firstPath);
    assert.equal(sent.filter((path)=>path.startsWith("/api/google/connect")).length,0);
    assert.equal(dom.window.document.querySelector("#connectGoogleDrive, #reconnectGoogle, #restoreGoogleDrive"),null);
    assert.equal(dom.window.location.pathname,"/");
    dom.window.close();
  });
}
