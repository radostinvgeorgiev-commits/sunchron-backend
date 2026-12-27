import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { directPeopleLinks, showSection } from "../public/v2/people.mjs";
import { readFileSync } from "node:fs";

test("direct People routes persist through preview failures, recover and never claim TURN calls work", async () => {
  const oldDoc = globalThis.document;
  const dom = new JSDOM(
    '<div id="dialog"><div data-v2-people-direct></div><div data-v2-people-body></div><button data-v2-people-tab="chats"></button><button data-v2-people-tab="wall"></button><button data-v2-people-tab="channels"></button></div><button id="inboxBtn"></button>',
  );
  globalThis.document = dom.window.document;
  try {
    const dialog = document.getElementById("dialog");
    dialog.close = () => {};
    const direct = dialog.querySelector("[data-v2-people-direct]"),
      body = dialog.querySelector("[data-v2-people-body]");
    const events = [];
    const context = {
      closeMobileMenu() {},
      dispatch: (event) => events.push(event),
    };
    document
      .getElementById("inboxBtn")
      .addEventListener("click", () => events.push("inbox"));
    direct.append(...directPeopleLinks(dialog, context));
    const fail = async () => {
      throw Error("preview offline");
    };
    for (const section of ["chats", "wall", "channels"]) {
      await showSection(dialog, context, section, fail);
      assert.deepEqual(
        [...direct.querySelectorAll("button")].map(
          (button) => button.dataset.v2Open,
        ),
        ["inbox", "dm", "community", "media"],
      );
      assert.match(body.textContent, /не (?:се зареди|можах да заредя)/iu);
    }
    for (const button of direct.querySelectorAll("button")) button.click();
    assert.deepEqual(events, [
      "inbox",
      "novarium:dm",
      "novarium:community",
      "novarium:media",
    ]);
    const recover = async (name) =>
      name === "messages"
        ? {
            listThreads: async () => [
              { peer: "friend", peerName: "Friend", lastMessage: "Здравей" },
            ],
          }
        : { getIceServers: async () => [{ urls: "turns:example.test" }] };
    await showSection(dialog, context, "chats", recover);
    assert.match(body.textContent, /Friend/u);
    assert.match(body.textContent, /TURN настройка.*трябва да се проверят/u);
    assert.doesNotMatch(
      body.textContent,
      /готови и през мобилни|Обажданията работят/u,
    );
    assert.equal(direct.querySelectorAll("button").length, 4);
  } finally {
    globalThis.document = oldDoc;
    dom.window.close();
  }
});

test("market CTA uses existing services event and conversation actions live in visible header", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  assert.match(read("../public/v2/specialists.mjs"), /novarium:services/u);
  assert.doesNotMatch(
    read("../public/v2/specialists.mjs"),
    /novarium:marketplace/u,
  );
  assert.match(
    read("../public/community.js"),
    /addEventListener\("novarium:services"/u,
  );
  assert.match(
    read("../public/nv-sidebar.js"),
    /actions\.append\(conversationOptions\)/u,
  );
  assert.doesNotMatch(
    read("../public/ui-refresh.js"),
    /conversationHeading\.append\(chatOptions\)/u,
  );
  for (const id of [
    "conversationFindBtn",
    "conversationShareBtn",
    "conversationExportBtn",
  ])
    assert.match(read("../public/index.html"), new RegExp(`id="${id}"`, "u"));
});
