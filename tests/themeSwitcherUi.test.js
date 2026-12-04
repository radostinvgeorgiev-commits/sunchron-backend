import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const readPublic = (file) =>
  readFile(new URL(`../public/${file}`, import.meta.url), "utf8");
const [index, help, themes, switcher, english] = await Promise.all(
  [
    "index.html",
    "help.html",
    "themes-and-senior-mode.js",
    "theme-switcher.js",
    "locale-en.js",
  ].map(readPublic),
);

test("the start page loads the looks, the large-text mode and the profile switcher", () => {
  assert.match(
    index,
    /<link rel="stylesheet" href="\/themes-and-senior-mode\.css[^"]*" \/>/u,
  );
  assert.match(
    index,
    /<script src="\/themes-and-senior-mode\.js[^"]*"><\/script>/u,
  );
  assert.match(index, /<script src="\/theme-switcher\.js[^"]*"><\/script>/u);
  // The look is applied in <head>, before the page paints.
  assert.ok(
    index.indexOf("/themes-and-senior-mode.js") < index.indexOf("</head>"),
  );
  const { document } = new JSDOM(index).window;
  const menu = document.getElementById("profileActions");
  const choices = [
    ...menu.querySelectorAll("#themeSwitcher [data-theme-choice]"),
  ];
  assert.deepEqual(
    choices.map((button) => [
      button.dataset.themeChoice,
      button.textContent.trim(),
    ]),
    [
      ["cosmos", "Нощен Космос"],
      ["day", "Светъл Ден"],
      ["gold", "Златен Премиум"],
      ["minimal", "Минимал"],
    ],
  );
  assert.equal(
    menu.querySelector("#seniorModeBtn").textContent.trim(),
    "Режим за възрастни",
  );
});

test("„За партньори“ is linked from the start page footer and from help", () => {
  const start = new JSDOM(index).window.document;
  assert.ok(
    start
      .querySelector('.landing-footer a[href="/partners.html"]')
      ?.textContent.includes("За партньори"),
  );
  const helpPage = new JSDOM(help).window.document;
  assert.ok(
    helpPage
      .querySelector('footer a[href="/partners.html"]')
      ?.textContent.includes("За партньори"),
  );
});

test("new words have an English version", () => {
  for (const line of [
    "Изглед|Appearance",
    "Минимал|Minimal",
    "Режим за възрастни|Senior mode",
    "За партньори|For partners",
  ]) {
    assert.ok(english.includes(`\n${line}\n`), line);
  }
});

test("pressing the buttons changes the look, remembers it and marks the pressed one", () => {
  const dom = new JSDOM(index, {
    url: "https://novariumai.com/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  try {
    window.eval(themes);
    window.eval(switcher);
    const { document } = window;
    const root = document.documentElement;
    assert.equal(root.dataset.theme, "cosmos");
    assert.equal(
      document
        .querySelector('[data-theme-choice="cosmos"]')
        .getAttribute("aria-pressed"),
      "true",
    );

    document.querySelector('[data-theme-choice="gold"]').click();
    assert.equal(root.dataset.theme, "gold");
    assert.equal(window.localStorage.getItem("novariumTheme"), "gold");
    assert.equal(
      document
        .querySelector('[data-theme-choice="gold"]')
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      document
        .querySelector('[data-theme-choice="cosmos"]')
        .getAttribute("aria-pressed"),
      "false",
    );

    const senior = document.getElementById("seniorModeBtn");
    senior.click();
    assert.equal(root.dataset.seniorMode, "true");
    assert.equal(senior.getAttribute("aria-pressed"), "true");
    senior.click();
    assert.equal(root.dataset.seniorMode, undefined);
    assert.equal(senior.getAttribute("aria-pressed"), "false");
  } finally {
    window.close();
  }
});

test("the light look repaints task cards and the large-text mode enlarges the chat", async () => {
  const css = await readPublic("theme-switcher.css");
  for (const part of [".task-column-header", ".task-card"]) {
    assert.ok(css.includes(part), part);
  }
  assert.match(
    css,
    /html\[data-senior-mode="true"\][\s\S]*?\.message[\s\S]*?font-size: 24px/u,
  );
});
