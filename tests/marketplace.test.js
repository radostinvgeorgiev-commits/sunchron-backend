import test from "node:test";
import assert from "node:assert/strict";
import { MarketplaceService } from "../src/services/marketplaceService.js";

test("marketplace creates, lists, and deletes product listings", async () => {
  const docs = new Map();
  const store = {
    get: async (_col, id) => (docs.has(id) ? { data: docs.get(id) } : null),
    commitOperations: async (ops) => {
      for (const op of ops) docs.set(op.id, op.data);
    },
  };
  const service = new MarketplaceService({ store });
  const seller = { email: "seller@example.com", displayName: "Магазин Радко" };

  const afterCreate = await service.create(seller, {
    title: "Смарт часовник",
    price: 99.5,
    currency: "EUR",
    category: "electronics",
    description: "Нов, в кутия.",
  });
  assert.equal(afterCreate.length, 1);
  assert.equal(afterCreate[0].price, 99.5);
  assert.equal(afterCreate[0].sellerName, "Магазин Радко");

  const afterDel = await service.remove(seller, afterCreate[0].id);
  assert.equal(afterDel.length, 0);
});
