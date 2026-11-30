import test from "node:test";
import assert from "node:assert/strict";
import { extractYouTubeId, MediaChannelsService } from "../src/services/mediaChannelsService.js";

test("media channels extract YouTube IDs, publish videos, like, subscribe, and delete", async () => {
  assert.equal(extractYouTubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(extractYouTubeId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(extractYouTubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ");

  const docs = new Map();
  const store = {
    get: async (_col, id) => (docs.has(id) ? { data: docs.get(id) } : null),
    commitOperations: async (ops) => {
      for (const op of ops) docs.set(op.id, op.data);
    },
  };
  const service = new MediaChannelsService({ store });
  const alice = { email: "alice@example.com", displayName: "Алис ТВ" };
  const bob = { email: "bob@example.com", displayName: "Боб" };

  const afterPublish = await service.publish(alice, {
    title: "Първо видео",
    videoUrl: "https://youtu.be/dQw4w9WgXcQ",
  });
  assert.equal(afterPublish.length, 1);
  assert.equal(afterPublish[0].channelName, "Алис ТВ");

  const afterLike = await service.toggleLike(bob, afterPublish[0].id);
  assert.equal(afterLike[0].likesCount, 1);
  assert.equal(afterLike[0].liked, true);

  const afterSub = await service.toggleSubscribe(bob, afterPublish[0].channelId);
  assert.equal(afterSub[0].subscribersCount, 1);
  assert.equal(afterSub[0].subscribed, true);

  const afterDel = await service.remove(alice, afterPublish[0].id);
  assert.equal(afterDel.length, 0);
});
