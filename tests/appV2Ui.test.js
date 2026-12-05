import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { JSDOM } from "jsdom";

const css = readFileSync(
  new URL("../public/app-v2.css", import.meta.url),
  "utf8",
);
const script = readFileSync(
  new URL("../public/app-v2.js", import.meta.url),
  "utf8",
);
const more = readFileSync(
  new URL("../public/v2/more.mjs", import.meta.url),
  "utf8",
);
const index = readFileSync(
  new URL("../public/index.html", import.meta.url),
  "utf8",
);

test("app-v2.css stays one small stylesheet", () => {
  assert.ok(
    statSync(new URL("../public/app-v2.css", import.meta.url)).size < 30 * 1024,
  );
});

test("app-v2.css has no gradients and keeps colours in the tokens", () => {
  assert.doesNotMatch(css, /gradient\s*\(/iu);
  const rules = css.slice(css.indexOf("/* ---------- Base"));
  assert.doesNotMatch(
    rules,
    /#[0-9a-f]{3,8}\b/iu,
    "a colour outside the tokens",
  );
  assert.doesNotMatch(rules, /\brgba?\(/iu, "a colour outside the tokens");
});

test("app-v2.css defines the four themes and Старши режим", () => {
  for (const theme of ["day", "gold", "minimal"]) {
    assert.match(
      css,
      new RegExp(`html\\[data-ui="v2"\\]\\[data-theme="${theme}"\\]`, "u"),
    );
  }
  assert.match(
    css,
    /html\[data-ui="v2"\] \{\s*\/\* Night \(default, "cosmos"\) \*\//u,
  );
  assert.match(
    css,
    /html\[data-ui="v2"\]\[data-senior-mode="true"\] \{[^}]*--v2-tap: 56px/u,
  );
});

test("every app-v2.css rule only applies when v2 is on", () => {
  const { window } = new JSDOM("<style></style>");
  const style = window.document.querySelector("style");
  style.textContent = css;

  function checkRules(rules) {
    let count = 0;
    for (const rule of rules) {
      if (rule.selectorText) {
        let depth = 0;
        let start = 0;
        const selectors = `${rule.selectorText},`;
        for (const [index, character] of Array.from(selectors).entries()) {
          if (character === "(") depth += 1;
          if (character === ")") depth -= 1;
          if (character === "," && depth === 0) {
            assert.match(selectors.slice(start, index).trim(), /^html\[data-ui="v2"\]/u);
            start = index + 1;
            count += 1;
          }
        }
      } else if (rule.cssRules) {
        count += checkRules(rule.cssRules);
      }
    }
    return count;
  }

  assert.ok(checkRules(style.sheet.cssRules) > 10);
  window.close();
});

test("the page loads the v2 shell deferred, without its stylesheet", () => {
  assert.match(index, /<script src="\/app-v2\.js\?v=[^"]+" defer><\/script>/u);
  assert.doesNotMatch(
    index,
    /app-v2\.css/u,
    "the stylesheet is added only when v2 is on",
  );
  assert.doesNotMatch(index, /v2\/more\.mjs/u, "„Още“ is loaded on demand");
});

function run(url, stored = {}) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body><textarea id=chatInput></textarea></body></html>",
    {
      url,
      runScripts: "outside-only",
    },
  );
  for (const [key, value] of Object.entries(stored))
    dom.window.localStorage.setItem(key, value);
  dom.window.eval(script);
  return dom.window;
}

test("v2 is ON by default on / and ?ui=classic turns it off", () => {
  const window = run("https://novariumai.com/");
  assert.equal(window.document.documentElement.dataset.ui, "v2");
  assert.ok(window.document.querySelector('link[href^="/app-v2.css"]'));
  assert.equal(window.document.querySelectorAll(".v2-tab").length, 4);

  const classic = run("https://novariumai.com/?ui=classic");
  assert.equal(classic.document.documentElement.dataset.ui, undefined);
  assert.equal(classic.document.querySelector(".v2-tabbar"), null);
  assert.equal(
    classic.document.querySelector('link[href^="/app-v2.css"]'),
    null,
  );
  assert.equal(classic.NovariumV2, undefined);
});

test("?ui=v2 adds the stylesheet and the four tabs, and is remembered", () => {
  const window = run("https://novariumai.com/?ui=v2");
  assert.equal(window.document.documentElement.dataset.ui, "v2");
  assert.ok(window.document.querySelector('link[href^="/app-v2.css"]'));
  const tabs = [...window.document.querySelectorAll(".v2-tab")].map(
    (tab) => tab.textContent,
  );
  assert.deepEqual(tabs, ["Чат", "Моят ден", "Хора", "Още"]);
  assert.equal(window.localStorage.getItem("novariumUi"), "v2");

  const again = run("https://novariumai.com/", { novariumUi: "v2" });
  assert.equal(again.document.querySelectorAll(".v2-tab").length, 4);
  const classic = run("https://novariumai.com/?ui=classic", {
    novariumUi: "v2",
  });
  assert.equal(classic.document.querySelector(".v2-tabbar"), null);
  assert.equal(classic.localStorage.getItem("novariumUi"), "classic");
});

test("Моят ден, Хора, Още и Специалисти are sheets loaded only when pressed", () => {
  const window = run("https://novariumai.com/?ui=v2");
  assert.deepEqual(
    [...window.NovariumV2.modules],
    ["day", "people", "more", "specialists", "workspace"],
  );
  for (const name of ["day", "people", "more", "specialists"]) {
    assert.match(
      script,
      new RegExp(`${name}: \\(\\) => import\\(\`/v2/${name}\\.mjs`, "u"),
    );
  }
  assert.doesNotMatch(
    index,
    /\/modules\//u,
    "the community modules are not loaded with the page",
  );
});

test("Хора loads each community module only for its own section", () => {
  const people = readFileSync(
    new URL("../public/v2/people.mjs", import.meta.url),
    "utf8",
  );
  for (const name of ["messages", "calls", "feed", "channels"]) {
    assert.match(people, new RegExp(`import\\(\`/modules/${name}\\.js`, "u"));
  }
  assert.doesNotMatch(
    people,
    /^import .*\/modules\//mu,
    "no community module is imported up front",
  );
  assert.doesNotMatch(people, /innerHTML/u);
});

test("Моят ден gathers the day plan, tasks, reminders and routines", () => {
  const day = readFileSync(
    new URL("../public/v2/day.mjs", import.meta.url),
    "utf8",
  );
  for (const piece of [
    "novarium:daily-plan",
    "novarium:todos",
    "focusBtn",
    "novarium:routines",
    "/api/todos",
    "/api/reminders",
    "/api/routines",
  ]) {
    assert.ok(day.includes(piece), piece);
  }
});

test("„Още“ only fires existing events and is a module of its own", () => {
  assert.match(more, /^export function open\(context\)/mu);
  for (const event of [...more.matchAll(/event: "(novarium:[a-z-]+)"/gu)].map(
    (match) => match[1],
  )) {
    const handled = [
      "community.js",
      "causes.js",
      "knowledge-files.js",
      "compare.js",
    ].some((file) =>
      readFileSync(
        new URL(`../public/${file}`, import.meta.url),
        "utf8",
      ).includes(`"${event}"`),
    );
    assert.ok(handled, `${event} has no listener`);
  }
  for (const file of [
    "public/v2/more.mjs",
    "public/v2/day.mjs",
    "public/v2/people.mjs",
    "public/v2/sheet.mjs",
    "public/v2/workspace.mjs",
    "public/web-panel.js",
    "public/app-v2.js",
  ]) {
    const check = spawnSync(process.execPath, ["--check", file], {
      cwd: new URL("..", import.meta.url),
      encoding: "utf8",
    });
    assert.equal(check.status, 0, check.stderr);
  }
});
