import assert from "node:assert/strict";
import test from "node:test";

import {
  avatarMemorySectionIds,
  avatarMemoryTopicLabel,
} from "../src/services/avatarMemoryTopics.js";

test("паметта показва всички 34 тематични секции, включително общите записи", () => {
  const sections = avatarMemorySectionIds();
  assert.equal(sections.length, 34);
  assert.equal(new Set(sections).size, 34);
  assert.ok(sections.every((id) => avatarMemoryTopicLabel(id)));
  assert.equal(sections.at(-1), "general");
});
