import test from "node:test";
import assert from "node:assert/strict";
import { DirectMessageService, userHandleFor } from "../src/services/directMessageService.js";

test("direct messages support people directory (no emails), handle-based DM, attachments, and reactions", async () => {
  const docs = new Map();
  const store = {
    get: async (_col, id) => (docs.has(id) ? { data: docs.get(id) } : null),
    commitOperations: async (ops) => {
      for (const op of ops) docs.set(op.id, op.data);
    },
  };
  const service = new DirectMessageService({ store });
  const alice = { email: "alice@example.com", displayName: "Алис" };
  const bob = { email: "bob@example.com", displayName: "Боб" };
  const charlie = { email: "charlie@example.com", displayName: "Чарли" };

  // Register Bob in directory
  await service.listPeople(bob);
  const peopleForAlice = await service.listPeople(alice);
  assert.equal(peopleForAlice.length, 1);
  assert.equal(peopleForAlice[0].name, "Боб");
  assert.equal(peopleForAlice[0].email, undefined); // Never leaks emails!

  // Send message by handle (no email typing!)
  const sent = await service.sendMessage(alice, {
    to: peopleForAlice[0].id,
    body: "Здравей, Боб!",
    attachment: {
      name: "photo.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    },
  });
  assert.equal(sent.from, userHandleFor(alice.email));
  assert.equal(sent.isMine, true);
  assert.equal(sent.attachment.name, "photo.png");

  const reacted = await service.toggleReaction(bob, sent.id, "❤️");
  assert.deepEqual(reacted.reactions["❤️"], [userHandleFor(bob.email)]);

  const bobThreads = await service.listThreads(bob);
  assert.equal(bobThreads.length, 1);
  assert.equal(bobThreads[0].peerName, "Алис");

  const threadMsgs = await service.listMessages(bob, bobThreads[0].peer);
  assert.equal(threadMsgs.length, 1);
  assert.equal(threadMsgs[0].isMine, false);

  const charlieThreads = await service.listThreads(charlie);
  assert.equal(charlieThreads.length, 0);

  await assert.rejects(
    () => service.sendMessage(alice, { to: userHandleFor(alice.email), body: "Само на себе си" }),
    /себе си/,
  );
});
