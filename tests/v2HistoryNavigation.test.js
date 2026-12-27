import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

// Use native dialog semantics if JSDOM implements them, and minimal open /
// close state otherwise. The actual browser robot verifies the top layer.
test("history selection closes its modal, preserves list handler, and switches to one new navigation dialog", async () => {
  const oldDoc = globalThis.document, oldMatch = globalThis.matchMedia;
  const dom = new JSDOM('<!doctype html><html data-ui="v2"><body><div id="conversationList"><button type="button" class="conversation-more">More</button><button type="button" class="conversation" data-session-id="session-1"><span>Chat One</span></button></div></body></html>');
  globalThis.document = dom.window.document; globalThis.matchMedia = () => ({ matches: false });
  if (!dom.window.HTMLDialogElement.prototype.showModal) dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  if (!dom.window.HTMLDialogElement.prototype.close) dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  try {
    const history = await import("../public/v2/history.mjs");
    const { createSheet, show } = await import("../public/v2/sheet.mjs");
    const list = document.getElementById("conversationList");
    let opened = null;
    list.addEventListener("click", (event) => {
      const choice = event.target.closest("button[data-session-id]");
      if (choice) {
        opened = choice.dataset.sessionId;
        // Match app.js: it replaces every conversation button synchronously.
        list.replaceChildren(...Array.from(list.children, (node) => node.cloneNode(true)));
        assert.equal(choice.isConnected, false);
      }
    });
    const dialog = history.open();
    assert.equal(dialog.open, true);
    list.querySelector(".conversation-more").click();
    assert.equal(dialog.open, true, "expand older conversations does not dismiss history");
    list.querySelector("button[data-session-id] span").click();
    assert.equal(dialog.open, false, "actual app.js conversation selector dismisses the modal");
    assert.equal(opened, "session-1", "native delegated conversation handler still fires");
    history.open(); assert.equal(dialog.open, true);
    const next = createSheet("Search"); show(next);
    assert.equal(dialog.open, false, "switching route closes the previous native navigation sheet");
    assert.equal(next.open, true);
    next.querySelector(".v2-sheet-close").click();
    assert.equal(next.open, false);
  } finally { globalThis.document = oldDoc; globalThis.matchMedia = oldMatch; dom.window.close(); }
});
