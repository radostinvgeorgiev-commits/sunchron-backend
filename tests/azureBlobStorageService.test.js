import assert from "node:assert/strict";
import test from "node:test";

import {
  createAzureBlobStorageService,
  isAzureBlobStorageConfigured,
} from "../src/services/azureBlobStorageService.js";

function fakeBlobClient() {
  const seen = { names: [] };
  const rows = new Map();
  const client = {
    getContainerClient(container) {
      assert.equal(container, "novarium-files");
      return {
        getBlockBlobClient(name) {
          seen.names.push(name);
          return {
            async uploadData(body, options) {
              rows.set(name, { body: Buffer.from(body), options });
              return { etag: '"etag-1"' };
            },
            async downloadToBuffer() {
              if (!rows.has(name)) throw Object.assign(new Error("missing"), { statusCode: 404 });
              return rows.get(name).body;
            },
            async deleteIfExists() {
              rows.delete(name);
              return {};
            },
          };
        },
      };
    },
  };
  return { client, rows, seen };
}

test("Azure Blob configuration is HTTPS, private and account-scoped", () => {
  assert.equal(
    isAzureBlobStorageConfigured({
      AZURE_STORAGE_ACCOUNT_URL: "https://novarium.blob.core.windows.net",
    }),
    true,
  );
  assert.equal(
    isAzureBlobStorageConfigured({
      AZURE_STORAGE_ACCOUNT_URL: "https://example.com",
    }),
    false,
  );
});

test("Blob objects stay under a stable hashed owner prefix", async () => {
  const fake = fakeBlobClient();
  const service = createAzureBlobStorageService({
    env: { AZURE_STORAGE_ACCOUNT_URL: "https://novarium.blob.core.windows.net" },
    client: fake.client,
  });
  const saved = await service.put("entra:user-1", "documents/report.pdf", Buffer.from("pdf"), {
    contentType: "application/pdf",
  });
  assert.equal(saved.bytes, 3);
  assert.match(fake.seen.names[0], /^[a-f0-9]{64}\/documents\/report\.pdf$/u);
  assert.equal(
    (await service.get("entra:user-1", "documents/report.pdf")).toString(),
    "pdf",
  );
  assert.equal(await service.get("entra:user-2", "documents/report.pdf"), null);
  await service.remove("entra:user-1", "documents/report.pdf");
  assert.equal(await service.get("entra:user-1", "documents/report.pdf"), null);
});

test("Blob service rejects traversal and cross-owner access paths", async () => {
  const fake = fakeBlobClient();
  const service = createAzureBlobStorageService({
    env: { AZURE_STORAGE_ACCOUNT_URL: "https://novarium.blob.core.windows.net" },
    client: fake.client,
  });
  await assert.rejects(
    service.put("owner", "../secret", Buffer.from("no")),
    { code: "AZURE_BLOB_ID_INVALID" },
  );
  await assert.rejects(service.put("", "file.txt", Buffer.from("no")), {
    code: "AZURE_BLOB_OWNER_REQUIRED",
  });
});
