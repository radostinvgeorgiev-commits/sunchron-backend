import test from "node:test";
import assert from "node:assert/strict";
import { DirectMessageService } from "../src/services/directMessageService.js";

test("direct messages support text, file/image attachments, reactions, and isolation", async () => {
  let doc = null;
  const store = { get: async () => doc, set: async (_id, val) => (doc = val) };
  const service = new DirectMessageService({ store });
  const alice = { email: "alice@example.com", displayName: "Алис" };
  const bob = { email: "bob@example.com", displayName: "Боб" };
  const charlie = { email: "charlie@example.com", displayName: "Чарли" };

  const sent = await service.sendMessage(alice, {
    to: bob.email,
    body: "Здравей, Боб!",
    attachment: {
      name: "photo.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    },
  });
  assert.equal(sent.from, "alice@example.com");
  assert.equal(sent.attachment.name, "photo.png");

  const reacted = await service.toggleReaction(bob, sent.id, "❤️");
  assert.deepEqual(reacted.reactions["❤️"], ["bob@example.com"]);

  const bobThreads = await service.listThreads(bob);
  assert.equal(bobThreads.length, 1);
  assert.equal(bobThreads[0].peer, "alice@example.com");

  const threadMsgs = await service.listMessages(bob, alice.email);
  assert.equal(threadMsgs.length, 1);
  assert.equal(threadMsgs[0].body, "Здравей, Боб!");

  const charlieThreads = await service.listThreads(charlie);
  assert.equal(charlieThreads.length, 0);

  await assert.rejects(
    () => service.sendMessage(alice, { to: alice.email, body: "Само на себе си" }),
    /себе си/,
  );
});
