import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const script = await readFile(new URL("../public/split-screen.js", import.meta.url), "utf8");

function createDom(width) {
  const dom = new JSDOM(`
    <body>
      <main id="appShell">
        <aside id="sidebar" class="mobile-visible">
          <button id="mobileMenuBtn">Menu</button>
          <nav id="sidebarMore"><button data-nav-event="novarium:test-module">Open</button></nav>
        </aside>
        <section id="chat-container"><textarea id="chatInput"></textarea></section>
        <div id="workspaceDivider" tabindex="0"></div>
        <aside id="workspacePanel" hidden>
          <section id="workspaceDashboard"></section>
          <section id="dataDrawer" hidden></section>
        </aside>
        <dialog id="codeWorkspace"></dialog>
        <div class="mobile-pane-switch">
          <button data-mobile-pane="chat" aria-pressed="true">Chat</button>
          <button data-mobile-pane="panel" aria-pressed="false">Panel</button>
        </div>
        <button data-workspace-close>Close</button>
        <div id="drawerBackdrop" hidden></div>
      </main>
      <div class="share-dialog" hidden><button class="share-close">Close dialog</button></div>
    </body>`, { runScripts: "outside-only", url: "https://novariumai.test/" });
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: width, writable: true });
  dom.window.matchMedia = (query) => ({ matches: query === "(max-width: 653px)" && width <= 653 });
  dom.window.document.getElementById("codeWorkspace").close = function close() {
    this.removeAttribute("open");
  };
  dom.window.document.getElementById("mobileMenuBtn").addEventListener("click", () => {
    dom.window.document.getElementById("sidebar").classList.toggle("mobile-visible");
  });
  dom.window.eval(script);
  return dom;
}

test("the workspace keeps chat available while mobile panes switch", async () => {
  const dom = createDom(390);
  try {
    const { document, NovariumWorkspace } = dom.window;
    const shell = document.getElementById("appShell");
    const workspace = document.getElementById("workspacePanel");
    const dashboard = document.getElementById("workspaceDashboard");
    assert.equal(workspace.hidden, true);

    NovariumWorkspace.open();
    assert.equal(workspace.hidden, false);
    assert.equal(dashboard.hidden, false);
    assert.equal(shell.dataset.mobilePane, "panel");
    assert.equal(document.querySelector('.mobile-pane-switch [data-mobile-pane="panel"]').getAttribute("aria-pressed"), "true");
    assert.equal(document.getElementById("chat-container").isConnected, true);

    document.querySelector('.mobile-pane-switch [data-mobile-pane="chat"]').click();
    assert.equal(shell.dataset.mobilePane, "chat");
    assert.equal(document.querySelector('.mobile-pane-switch [data-mobile-pane="chat"]').getAttribute("aria-pressed"), "true");
    assert.equal(workspace.hidden, false);

    document.getElementById("dataDrawer").hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(shell.dataset.mobilePane, "panel");
    assert.equal(dashboard.hidden, true);
    document.getElementById("dataDrawer").hidden = true;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(workspace.hidden, true);
    assert.equal(shell.dataset.mobilePane, "chat");
  } finally {
    dom.window.close();
  }
});

test("desktop divider keyboard resizing persists its panel width", () => {
  const dom = createDom(1280);
  try {
    const { document, localStorage } = dom.window;
    const divider = document.getElementById("workspaceDivider");
    const shell = document.getElementById("appShell");
    shell.classList.add("workspace-open");
    const initial = Number.parseInt(shell.style.getPropertyValue("--nv-workspace-width"), 10);
    divider.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    const next = Number.parseInt(shell.style.getPropertyValue("--nv-workspace-width"), 10);
    assert.equal(next, initial + 16);
    assert.equal(localStorage.getItem("novariumWorkspaceWidth"), String(next));
    assert.equal(divider.getAttribute("aria-valuenow"), String(next));
  } finally {
    dom.window.close();
  }
});

test("navigation module entries emit their declared module events", () => {
  const dom = createDom(1280);
  try {
    let opened = 0;
    dom.window.document.addEventListener("novarium:test-module", () => opened += 1);
    dom.window.document.querySelector("[data-nav-event]").click();
    assert.equal(opened, 1);
    assert.equal(dom.window.document.getElementById("sidebar").classList.contains("mobile-visible"), false);
  } finally {
    dom.window.close();
  }
});

test("the native code workspace is mounted in the right panel without modal overlay", async () => {
  const dom = createDom(390);
  try {
    const { document } = dom.window;
    const shell = document.getElementById("appShell");
    const workspace = document.getElementById("workspacePanel");
    const codeWorkspace = document.getElementById("codeWorkspace");
    assert.equal(codeWorkspace.parentElement, workspace);
    assert.equal(codeWorkspace.getAttribute("aria-modal"), "false");

    codeWorkspace.setAttribute("open", "");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(workspace.hidden, false);
    assert.equal(document.getElementById("workspaceDashboard").hidden, true);
    assert.equal(shell.dataset.mobilePane, "panel");
    assert.equal(document.getElementById("chat-container").isConnected, true);

    document.getElementById("dataDrawer").hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(codeWorkspace.open, false);
    assert.equal(workspace.hidden, false);

    document.getElementById("dataDrawer").hidden = true;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(workspace.hidden, true);
    assert.equal(shell.dataset.mobilePane, "chat");
  } finally {
    dom.window.close();
  }
});

test("the right-panel drawer closes mounted dialogs via their close button", async () => {
  const dom = createDom(1280);
  try {
    const { document } = dom.window;
    const workspace = document.getElementById("workspacePanel");
    const drawer = document.getElementById("dataDrawer");
    const dialog = workspace.querySelector(".share-dialog");
    const closeButton = dialog.querySelector(".share-close");
    let closeClicks = 0;
    closeButton.addEventListener("click", () => {
      closeClicks += 1;
      dialog.hidden = true;
    });

    dialog.hidden = false;
    drawer.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(closeClicks, 1);
    assert.equal(dialog.hidden, true);
    assert.equal(drawer.hidden, false);
    assert.equal(workspace.hidden, false);
  } finally {
    dom.window.close();
  }
});

test("opening a module closes the drawer automatically", async () => {
  const dom = createDom(1280);
  try {
    const { document } = dom.window;
    const workspace = document.getElementById("workspacePanel");
    const drawer = document.getElementById("dataDrawer");
    const dialog = workspace.querySelector(".share-dialog");

    drawer.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(workspace.hidden, false);
    assert.equal(drawer.hidden, false);

    dialog.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(drawer.hidden, true);
    assert.equal(dialog.hidden, false);
    assert.equal(workspace.hidden, false);
  } finally {
    dom.window.close();
  }
});


test("voice capture remains a modal outside the workspace while normal modules mount", async () => {
  const dom = createDom(390);
  try {
    const { document } = dom.window;
    const workspace = document.getElementById("workspacePanel");
    const voice = document.createElement("div");
    voice.className = "share-dialog live-voice-dialog";
    voice.setAttribute("aria-modal", "true");
    document.body.append(voice);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(voice.parentElement, document.body);
    assert.equal(voice.getAttribute("aria-modal"), "true");
    assert.equal(workspace.hidden, true);
    assert.equal(workspace.querySelector(".share-dialog").parentElement, workspace);
  } finally { dom.window.close(); }
});
