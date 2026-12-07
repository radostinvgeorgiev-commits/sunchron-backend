import assert from "node:assert/strict";
import test from "node:test";
import {
  publishBlueskyPost,
  publishFacebookPost,
  publishLinkedInPost,
  publishXPost,
  SocialPublishError,
} from "../src/services/socialPublishService.js";

test("social publishers validate required tokens, URNs, and length limits", async () => {
  await assert.rejects(
    () => publishFacebookPost({ pageId: "123", message: "Hi" }),
    (e) => e instanceof SocialPublishError && e.code === "FACEBOOK_TOKEN_MISSING",
  );
  await assert.rejects(
    () => publishLinkedInPost({ authorUrn: "bad-urn", accessToken: "tok", text: "Hi" }),
    (e) => e instanceof SocialPublishError && e.code === "LINKEDIN_AUTHOR_INVALID",
  );
  await assert.rejects(
    () => publishXPost({ bearerToken: "tok", text: "a".repeat(281) }),
    (e) => e instanceof SocialPublishError && e.code === "X_TEXT_TOO_LONG",
  );
  await assert.rejects(
    () => publishBlueskyPost({ accessJwt: "jwt", did: "did:plc:123", text: "b".repeat(301) }),
    (e) => e instanceof SocialPublishError && e.code === "BLUESKY_TEXT_TOO_LONG",
  );
});

test("social publishers post cleanly to Facebook, LinkedIn, X, and Bluesky", async () => {
  const fb = await publishFacebookPost(
    { pageId: "page-1", accessToken: "fb-tok", message: "Нов пост", link: "https://novariumai.com" },
    {
      fetchImpl: async (url) => {
        assert.match(url, /graph\.facebook\.com\/v21\.0\/page-1\/feed$/u);
        return { ok: true, status: 200, json: async () => ({ id: "fb_1" }) };
      },
    },
  );
  assert.deepEqual(fb, { ok: true, platform: "facebook", postId: "fb_1" });

  const li = await publishLinkedInPost(
    { authorUrn: "urn:li:organization:999", accessToken: "li-tok", text: "NovariumAI update" },
    {
      fetchImpl: async (url) => {
        assert.equal(url, "https://api.linkedin.com/v2/ugcPosts");
        return { ok: true, status: 201, json: async () => ({ id: "li_1" }) };
      },
    },
  );
  assert.deepEqual(li, { ok: true, platform: "linkedin", postId: "li_1" });

  const x = await publishXPost(
    { bearerToken: "x-tok", text: "Hello from NovariumAI" },
    {
      fetchImpl: async (url) => {
        assert.equal(url, "https://api.x.com/2/tweets");
        return { ok: true, status: 201, json: async () => ({ data: { id: "tw_1" } }) };
      },
    },
  );
  assert.deepEqual(x, { ok: true, platform: "x", postId: "tw_1" });

  const bsky = await publishBlueskyPost(
    { accessJwt: "bsky-jwt", did: "did:plc:abc", text: "Hello Bluesky" },
    {
      fetchImpl: async (url) => {
        assert.equal(url, "https://bsky.social/xrpc/com.atproto.repo.createRecord");
        return { ok: true, status: 200, json: async () => ({ uri: "at://1", cid: "cid_1" }) };
      },
    },
  );
  assert.deepEqual(bsky, { ok: true, platform: "bluesky", uri: "at://1", cid: "cid_1" });
});

test("social publishers map upstream HTTP failures cleanly", async () => {
  await assert.rejects(
    () =>
      publishXPost(
        { bearerToken: "tok", text: "Hi" },
        { fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) },
      ),
    (e) => e instanceof SocialPublishError && e.code === "SOCIAL_UPSTREAM_ERROR" && e.status === 401,
  );
});
