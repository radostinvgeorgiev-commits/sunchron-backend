import test from "node:test";
import assert from "node:assert/strict";
import { searchPages, createPage, NotionServiceError } from "../src/services/notionService.js";

test("notionService - валидация при липсващ токен", async () => {
  await assert.rejects(
    () => searchPages("test", { token: "" }),
    (err) => {
      assert.ok(err instanceof NotionServiceError);
      assert.equal(err.code, "NOTION_TOKEN_MISSING");
      return true;
    }
  );
});

test("notionService - валидация при липсващ parentId или title", async () => {
  await assert.rejects(
    () => createPage({ token: "secret_token", parentId: "", title: "Test" }),
    (err) => {
      assert.equal(err.code, "NOTION_PARENT_MISSING");
      return true;
    }
  );

  await assert.rejects(
    () => createPage({ token: "secret_token", parentId: "12345", title: "" }),
    (err) => {
      assert.equal(err.code, "NOTION_TITLE_MISSING");
      return true;
    }
  );
});

test("notionService - успешно търсене на страници (searchPages)", async () => {
  const mockFetch = async (url, options) => {
    assert.equal(url, "https://api.notion.com/v1/search");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer secret_token");
    return {
      ok: true,
      status: 200,
      json: async () => ({ results: [{ id: "page-1", object: "page" }] }),
    };
  };

  const results = await searchPages("test-query", { token: "secret_token", fetchImpl: mockFetch });
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "page-1");
});

test("notionService - успешно създаване на страница (createPage)", async () => {
  const mockFetch = async (url, options) => {
    assert.equal(url, "https://api.notion.com/v1/pages");
    assert.equal(options.method, "POST");
    const body = JSON.parse(options.body);
    assert.equal(body.parent.page_id, "parent-123");
    assert.equal(body.properties.title[0].text.content, "Нова страница");
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "new-page-id", object: "page" }),
    };
  };

  const res = await createPage(
    {
      token: "secret_token",
      parentId: "parent-123",
      title: "Нова страница",
      content: "Съдържание",
    },
    { fetchImpl: mockFetch }
  );
  assert.equal(res.id, "new-page-id");
});

test("notionService - обработка на upstream грешка от Notion", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 401,
    text: async () => "Unauthorized",
  });

  await assert.rejects(
    () => searchPages("query", { token: "bad_token", fetchImpl: mockFetch }),
    (err) => {
      assert.ok(err instanceof NotionServiceError);
      assert.equal(err.status, 401);
      assert.equal(err.code, "NOTION_UPSTREAM_ERROR");
      return true;
    }
  );
});
