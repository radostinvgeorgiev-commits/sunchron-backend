import assert from "node:assert/strict";
import test from "node:test";
import { open } from "../public/v2/people.mjs";
import { readFileSync } from "node:fs";

test("the primary Community and legacy deep links open real routes without a preview fetch", () => {
  const events = [];
  let closes = 0;
  const context = { closeMobileMenu() { closes++; }, dispatch(event) { events.push(event); } };
  open(context);
  for (const section of ["chats","wall","channels","unknown","__proto__"]) open(context, section);
  assert.deepEqual(events, ["novarium:dm","novarium:dm","novarium:community","novarium:media","novarium:dm","novarium:dm"]);
  assert.equal(closes,events.length);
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
