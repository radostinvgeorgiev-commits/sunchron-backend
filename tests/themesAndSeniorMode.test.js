import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const cssPath = path.resolve("public/themes-and-senior-mode.css");
const jsPath = path.resolve("public/themes-and-senior-mode.js");

function loadThemeModule({ storedTheme = null, storedSenior = null } = {}) {
  const storage = new Map();
  if (storedTheme !== null) storage.set("novariumTheme", storedTheme);
  if (storedSenior !== null) storage.set("novariumSeniorMode", storedSenior);

  const events = [];
  const dataset = {};
  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const sandbox = {
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, val) => storage.set(key, String(val)),
    },
    document: {
      documentElement: { dataset },
      dispatchEvent: (event) => events.push(event),
    },
    CustomEvent: FakeCustomEvent,
  };
  sandbox.globalThis = sandbox;

  const code = fs.readFileSync(jsPath, "utf8");
  vm.runInNewContext(code, sandbox);
  return { api: sandbox.NovariumTheme, dataset, storage, events };
}

test("NovariumTheme defaults to cosmos theme and seniorMode=false", () => {
  const { api, dataset } = loadThemeModule();
  assert.equal(api.getTheme(), "cosmos");
  assert.equal(api.isSeniorMode(), false);
  assert.equal(dataset.theme, "cosmos");
  assert.equal(dataset.seniorMode, undefined);
  assert.equal(api.listThemes().length, 4);
});

test("NovariumTheme validates themes, falls back to cosmos, and persists changes", () => {
  const { api, dataset, storage, events } = loadThemeModule();
  assert.equal(api.setTheme("gold"), "gold");
  assert.equal(dataset.theme, "gold");
  assert.equal(storage.get("novariumTheme"), "gold");
  assert.equal(events.at(-1)?.type, "novarium:theme-change");
  assert.deepEqual(
    { ...events.at(-1)?.detail },
    { theme: "gold", seniorMode: false },
  );

  assert.equal(api.setTheme("not-a-theme"), "cosmos");
  assert.equal(dataset.theme, "cosmos");
});

test("NovariumTheme toggles seniorMode and restores saved preferences", () => {
  const { api, dataset, storage } = loadThemeModule({
    storedTheme: "day",
    storedSenior: "true",
  });
  assert.equal(api.getTheme(), "day");
  assert.equal(api.isSeniorMode(), true);
  assert.equal(dataset.theme, "day");
  assert.equal(dataset.seniorMode, "true");

  assert.equal(api.toggleSeniorMode(), false);
  assert.equal(dataset.seniorMode, undefined);
  assert.equal(storage.get("novariumSeniorMode"), "false");
});

test("themes-and-senior-mode.css defines all 4 themes and senior mode rules", () => {
  const css = fs.readFileSync(cssPath, "utf8");
  for (const theme of ["cosmos", "day", "gold", "minimal"]) {
    assert.match(css, new RegExp(`data-theme="${theme}"`));
  }
  assert.match(css, /data-senior-mode="true"/);
  assert.match(css, /min-height:\s*48px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /forced-colors:\s*active/);
  assert.match(css, /prefers-contrast:\s*more/);
});
