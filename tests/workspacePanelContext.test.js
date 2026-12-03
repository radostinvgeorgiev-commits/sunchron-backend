import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  sanitizeWorkspacePanelContext,
  buildWorkspacePanelContextLine,
} from "../src/routes/chat.js";

test("sanitizeWorkspacePanelContext accepts valid open panel and strips control chars", () => {
  const result = sanitizeWorkspacePanelContext({
    open: true,
    module: "drawer",
    title: "  Памет\n\tсекции  ",
  });
  assert.deepEqual(result, {
    open: true,
    module: "drawer",
    title: "Памет секции",
  });
});

test("sanitizeWorkspacePanelContext rejects closed, empty, or invalid inputs", () => {
  assert.equal(sanitizeWorkspacePanelContext(null), null);
  assert.equal(sanitizeWorkspacePanelContext({ open: false, module: "drawer", title: "Памет" }), null);
  assert.equal(sanitizeWorkspacePanelContext({ open: true, module: "drawer", title: "   " }), null);
});

test("sanitizeWorkspacePanelContext normalizes unknown module and truncates long title", () => {
  const longTitle = "А".repeat(140);
  const result = sanitizeWorkspacePanelContext({
    open: true,
    module: "injected-module",
    title: longTitle,
  });
  assert.equal(result.module, "panel");
  assert.equal(result.title.length, 80);
});

test("buildWorkspacePanelContextLine formats Bulgarian and English context safely", () => {
  const bg = buildWorkspacePanelContextLine(
    { open: true, module: "browser", title: "Браузър" },
    "bg",
  );
  assert.match(bg, /Отворен десен панел в момента: „Браузър“ \(browser\)/);

  const en = buildWorkspacePanelContextLine(
    { open: true, module: "code", title: "Code Workspace" },
    "en",
  );
  assert.match(en, /Currently open right-hand workspace panel: "Code Workspace" \(code\)/);

  assert.equal(buildWorkspacePanelContextLine({ open: false, title: "Памет" }, "bg"), "");
});

test("Split-screen and Memory UI hooks exist in client files", () => {
  const splitJs = fs.readFileSync(
    path.resolve("public/split-screen.js"),
    "utf8",
  );
  const appJs = fs.readFileSync(path.resolve("public/app.js"), "utf8");
  assert.match(splitJs, /function getContext\(\)/);
  assert.match(splitJs, /getContext,/);
  assert.match(appJs, /data-memory-topic-filter=/);
  assert.match(appJs, /data-memory-topic-summarize=/);
  assert.match(appJs, /data-memory-export-json/);
  assert.match(appJs, /data-memory-sync-drive/);
  assert.match(appJs, /workspaceContext:\s*globalThis\.NovariumWorkspace\.getContext\(\)/);
});
