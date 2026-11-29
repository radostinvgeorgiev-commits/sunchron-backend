import test from "node:test";
import assert from "node:assert/strict";

import {
  COMMUNITY_CATEGORIES,
  createCommunityFeedService,
} from "../src/services/communityFeedService.js";

function memoryStore() {
  const docs = new Map();
  return {
    async get(collection, id) {
      const data = docs.get(`${collection}/${id}`);
      return data ? { data: structuredClone(data) } : null;
    },
    async commitOperations([op]) {
      docs.set(`${op.collection}/${op.id}`, structuredClone(op.data));
    },
  };
}

test("community feed supports posting, likes, comments, auto-hide on 3 reports, and owner moderation", async () => {
  const service = createCommunityFeedService({ store: memoryStore(), now: () => 1000 });
  const maria = { memoryOwnerId: "u-maria", displayName: "Мария Иванова", role: "member" };
  const ivan = { memoryOwnerId: "u-ivan", displayName: "Иван", role: "member" };
  const petya = { memoryOwnerId: "u-petya", displayName: "Петя", role: "member" };
  const owner = { memoryOwnerId: "u-owner", displayName: "Радко", role: "owner" };

  assert.ok(COMMUNITY_CATEGORIES.length >= 5);

  let posts = await service.create(maria, {
    category: "creation",
    title: "Моят нов дизайн",
    body: "Направих го с Дизайнер + Художник в NovariumAI!",
  });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].author, "Мария"); // First name only, no surname/email leak
  const postId = posts[0].id;

  posts = await service.toggleLike(ivan, postId);
  assert.equal(posts[0].likesCount, 1);
  assert.equal(posts[0].liked, true);

  posts = await service.addComment(ivan, postId, "Страхотно е!");
  assert.equal(posts[0].comments.length, 1);
  assert.equal(posts[0].comments[0].text, "Страхотно е!");

  // Non-author member cannot delete another person's post.
  await assert.rejects(() => service.remove(ivan, postId), { code: "COMMUNITY_FORBIDDEN" });

  // 3 distinct reports auto-hide the post from other members, while owner still sees it.
  await service.report(ivan, postId);
  await service.report(petya, postId);
  await service.report(owner, postId);
  const forIvan = await service.list(ivan);
  assert.equal(forIvan.length, 0);
  const forOwner = await service.list(owner);
  assert.equal(forOwner.length, 1);
  assert.equal(forOwner[0].hidden, true);

  // Owner can delete moderated post.
  const afterDelete = await service.remove(owner, postId);
  assert.equal(afterDelete.length, 0);
});
