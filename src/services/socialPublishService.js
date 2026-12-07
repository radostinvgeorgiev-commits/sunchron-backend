const DEFAULT_TIMEOUT_MS = 10_000;

export class SocialPublishError extends Error {
  constructor(message, code = "SOCIAL_PUBLISH_ERROR", status = 502) {
    super(message);
    this.name = "SocialPublishError";
    this.code = code;
    this.status = status;
  }
}

function requireNonEmpty(value, field, code) {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean) {
    throw new SocialPublishError(`Липсва задължително поле: ${field}.`, code, 400);
  }
  return clean;
}

async function socialFetch(url, options, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, platform = "Social" } = {}) {
  try {
    const response = await fetchImpl(url, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new SocialPublishError(
        `${platform} върна грешка HTTP ${response.status}.`,
        "SOCIAL_UPSTREAM_ERROR",
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }
    return data;
  } catch (error) {
    if (error instanceof SocialPublishError) throw error;
    const isTimeout = error?.name === "AbortError" || error?.name === "TimeoutError";
    throw new SocialPublishError(
      isTimeout ? `${platform} не отговори навреме.` : `Връзката с ${platform} не е достъпна.`,
      isTimeout ? "SOCIAL_TIMEOUT" : "SOCIAL_NETWORK_ERROR",
      isTimeout ? 504 : 502,
    );
  }
}

export async function publishFacebookPost(
  { pageId, accessToken, message, link } = {},
  options = {},
) {
  const cleanPageId = requireNonEmpty(pageId, "pageId", "FACEBOOK_PAGE_ID_MISSING");
  const cleanToken = requireNonEmpty(accessToken, "accessToken", "FACEBOOK_TOKEN_MISSING");
  const cleanMessage = requireNonEmpty(message, "message", "SOCIAL_EMPTY_MESSAGE");

  const payload = {
    message: cleanMessage.slice(0, 5000),
    ...(typeof link === "string" && /^https?:\/\//iu.test(link.trim()) ? { link: link.trim() } : {}),
  };

  const data = await socialFetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(cleanPageId)}/feed`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    { ...options, platform: "Facebook" },
  );

  return { ok: true, platform: "facebook", postId: data?.id || null };
}

export async function publishLinkedInPost(
  { authorUrn, accessToken, text } = {},
  options = {},
) {
  const cleanAuthor = requireNonEmpty(authorUrn, "authorUrn", "LINKEDIN_AUTHOR_MISSING");
  if (!/^urn:li:(?:person|organization):[A-Za-z0-9_-]+$/u.test(cleanAuthor)) {
    throw new SocialPublishError("Невалиден LinkedIn authorUrn.", "LINKEDIN_AUTHOR_INVALID", 400);
  }
  const cleanToken = requireNonEmpty(accessToken, "accessToken", "LINKEDIN_TOKEN_MISSING");
  const cleanText = requireNonEmpty(text, "text", "SOCIAL_EMPTY_MESSAGE");

  const data = await socialFetch(
    "https://api.linkedin.com/v2/ugcPosts",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        "Content-Type": "application/json",
        "X-Restli-Protocol-Version": "2.0.0",
      },
      body: JSON.stringify({
        author: cleanAuthor,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: cleanText.slice(0, 3000) },
            shareMediaCategory: "NONE",
          },
        },
        visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
      }),
    },
    { ...options, platform: "LinkedIn" },
  );

  return { ok: true, platform: "linkedin", postId: data?.id || null };
}

export async function publishXPost({ bearerToken, text } = {}, options = {}) {
  const cleanToken = requireNonEmpty(bearerToken, "bearerToken", "X_TOKEN_MISSING");
  const cleanText = requireNonEmpty(text, "text", "SOCIAL_EMPTY_MESSAGE");
  if (cleanText.length > 280) {
    throw new SocialPublishError("Постът в X не може да надвишава 280 символа.", "X_TEXT_TOO_LONG", 400);
  }

  const data = await socialFetch(
    "https://api.x.com/2/tweets",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: cleanText }),
    },
    { ...options, platform: "X" },
  );

  return { ok: true, platform: "x", postId: data?.data?.id || null };
}

export async function publishBlueskyPost({ accessJwt, did, text } = {}, options = {}) {
  const cleanJwt = requireNonEmpty(accessJwt, "accessJwt", "BLUESKY_TOKEN_MISSING");
  const cleanDid = requireNonEmpty(did, "did", "BLUESKY_DID_MISSING");
  const cleanText = requireNonEmpty(text, "text", "SOCIAL_EMPTY_MESSAGE");
  if (cleanText.length > 300) {
    throw new SocialPublishError("Постът в Bluesky не може да надвишава 300 символа.", "BLUESKY_TEXT_TOO_LONG", 400);
  }

  const data = await socialFetch(
    "https://bsky.social/xrpc/com.atproto.repo.createRecord",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanJwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        repo: cleanDid,
        collection: "app.bsky.feed.post",
        record: {
          $type: "app.bsky.feed.post",
          text: cleanText,
          createdAt: new Date().toISOString(),
        },
      }),
    },
    { ...options, platform: "Bluesky" },
  );

  return { ok: true, platform: "bluesky", uri: data?.uri || null, cid: data?.cid || null };
}
