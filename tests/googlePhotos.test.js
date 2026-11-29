import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAuthorizationUrl,
  createSession,
  resetGoogleSessionsForTests,
} from "../src/services/googleDriveService.js";
import {
  createPhotosPickerSession,
  listPhotosPickerItems,
} from "../src/services/googlePhotosService.js";

test.beforeEach(() => {
  resetGoogleSessionsForTests();
  process.env.GOOGLE_CLIENT_ID = "google-client";
  process.env.GOOGLE_CLIENT_SECRET = "google-secret";
  process.env.GOOGLE_REDIRECT_URI = "https://novariumai.com/api/google/callback";
  process.env.GOOGLE_SESSION_ENCRYPTION_KEY = "google-session-key";
});

test.afterEach(() => {
  resetGoogleSessionsForTests();
});

test("supports photos picker scope and session/mediaItems lifecycle", async () => {
  const url = new URL(buildAuthorizationUrl("st-p", ["photos"]));
  assert.match(
    url.searchParams.get("scope") || "",
    /https:\/\/www\.googleapis\.com\/auth\/photospicker\.mediaitems\.readonly/u,
  );

  const id = await createSession({
    access_token: "tok",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
  });

  const session = await createPhotosPickerSession(id, async () =>
    new Response(
      JSON.stringify({ id: "ps-1", pickerUri: "https://photospicker.google.com/s/ps-1" }),
      { status: 200 },
    ),
  );
  assert.equal(session.id, "ps-1");
  assert.equal(session.pickerUri, "https://photospicker.google.com/s/ps-1");

  const items = await listPhotosPickerItems(id, "ps-1", async () =>
    new Response(
      JSON.stringify({
        mediaItems: [
          {
            id: "m-1",
            type: "PHOTO",
            mediaFile: { mimeType: "image/jpeg", filename: "sunset.jpg", baseUrl: "https://lh3.googleusercontent.com/x" },
          },
        ],
      }),
      { status: 200 },
    ),
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].filename, "sunset.jpg");
});
