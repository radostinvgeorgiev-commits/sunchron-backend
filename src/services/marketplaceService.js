import crypto from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { userHandleFor } from "./directMessageService.js";

const COLLECTION = "synchron-market-v1";
const DOC_ID = "items";
const MAX_ITEMS = 250;

export const MARKET_CATEGORIES = Object.freeze([
  { id: "electronics", label: "Електроника" },
  { id: "home", label: "Дом и градина" },
  { id: "fashion", label: "Мода" },
  { id: "services", label: "Услуги" },
  { id: "digital", label: "Дигитални" },
  { id: "other", label: "Други" },
]);

const VALID_CATS = new Set(MARKET_CATEGORIES.map((c) => c.id));
const VALID_CURRENCIES = new Set(["EUR", "BGN", "USD"]);

function normalizeSeller(owner = {}) {
  const id = userHandleFor(owner.email || owner.memoryOwnerId || owner.id || "");
  const name = String(owner.displayName || owner.name || "Продавач").trim().slice(0, 60);
  const parts = name.split(/\s+/).filter(Boolean);
  const initials = parts.length > 1 ? (parts[0][0] + parts[1][0]).toUpperCase() : name.slice(0, 2).toUpperCase();
  return { id, name, initials };
}

export class MarketplaceService {
  constructor({ store = null } = {}) {
    this._store = store;
    this._mem = [];
  }

  _docStore() {
    if (this._store) return this._store;
    try {
      this._store = createFirestoreDocumentStore();
      return this._store;
    } catch {
      return null;
    }
  }

  async _read() {
    const store = this._docStore();
    if (!store) return [...this._mem];
    try {
      const row = await store.get(COLLECTION, DOC_ID);
      const data = row?.data || row;
      return Array.isArray(data?.items) ? data.items : [];
    } catch {
      return [...this._mem];
    }
  }

  async _write(items) {
    const trimmed = items.slice(-MAX_ITEMS);
    this._mem = trimmed;
    const store = this._docStore();
    if (!store) return;
    try {
      await store.commitOperations([
        { type: "set", collection: COLLECTION, id: DOC_ID, data: { items: trimmed, updatedAt: new Date().toISOString() } },
      ]);
    } catch {}
  }

  _serialize(items, owner) {
    const me = normalizeSeller(owner).id;
    const isOwner = owner?.role === "owner";
    return items
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .map((item) => ({
        ...item,
        mine: item.sellerId === me,
        canDelete: item.sellerId === me || isOwner,
      }));
  }

  async list(owner) {
    return this._serialize(await this._read(), owner);
  }

  async create(owner, { title, price, currency, category, description, imageDataUrl, kind, city } = {}) {
    const seller = normalizeSeller(owner);
    if (!seller.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    const cleanTitle = String(title || "").trim().slice(0, 120);
    const numPrice = Number(price);
    if (cleanTitle.length < 2) {
      const err = new Error("Въведи име (поне 2 знака).");
      err.status = 400;
      throw err;
    }
    if (!Number.isFinite(numPrice) || numPrice < 0 || numPrice > 1_000_000) {
      const err = new Error("Въведи валидна цена.");
      err.status = 400;
      throw err;
    }
    const cur = VALID_CURRENCIES.has(String(currency || "").toUpperCase())
      ? String(currency).toUpperCase()
      : "EUR";
    const itemKind = kind === "service" ? "service" : "product";
    const cat = VALID_CATS.has(category) ? category : itemKind === "service" ? "services" : "other";
    const desc = String(description || "").trim().slice(0, 1000);
    const cleanCity = String(city || "").trim().slice(0, 60);
    let safeImg = "";
    if (typeof imageDataUrl === "string" && imageDataUrl.startsWith("data:image/") && imageDataUrl.length <= 480_000) {
      safeImg = imageDataUrl;
    }

    const items = await this._read();
    items.push({
      id: crypto.randomUUID(),
      kind: itemKind,
      city: cleanCity,
      title: cleanTitle,
      price: Math.round(numPrice * 100) / 100,
      currency: cur,
      category: cat,
      description: desc,
      imageDataUrl: safeImg,
      sellerId: seller.id,
      sellerName: seller.name,
      sellerInitials: seller.initials,
      createdAt: new Date().toISOString(),
    });
    await this._write(items);
    return this._serialize(items, owner);
  }

  async remove(owner, itemId) {
    const me = normalizeSeller(owner).id;
    const isOwner = owner?.role === "owner";
    const items = await this._read();
    const idx = items.findIndex((i) => i.id === itemId);
    if (idx < 0) return this._serialize(items, owner);
    if (items[idx].sellerId !== me && !isOwner) {
      const err = new Error("Нямаш права да изтриеш тази обява.");
      err.status = 403;
      throw err;
    }
    items.splice(idx, 1);
    await this._write(items);
    return this._serialize(items, owner);
  }
}

let singleton = null;
export function getMarketplaceService() {
  if (!singleton) singleton = new MarketplaceService();
  return singleton;
}
