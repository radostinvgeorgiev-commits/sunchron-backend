import assert from "node:assert/strict";
import test from "node:test";

import {
  createMicrosoftGraphService,
  MicrosoftGraphError,
} from "../src/services/microsoftGraphService.js";

test("Microsoft Graph uses only graph.microsoft.com and delegated bearer auth", async () => {
  const seen = [];
  const service = createMicrosoftGraphService({
    fetchImpl: async (url, options) => {
      seen.push({ url: String(url), options });
      return new Response(
        JSON.stringify({
          id: "microsoft-user",
          displayName: "Тест",
          mail: "test@example.com",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    },
  });
  const profile = await service.profile("delegated-token");
  assert.equal(profile.email, "test@example.com");
  assert.equal(new URL(seen[0].url).origin, "https://graph.microsoft.com");
  assert.equal(seen[0].options.headers.Authorization, "Bearer delegated-token");
});

test("Graph maps Drive and Calendar answers to stable application fields", async () => {
  const files = [{ id: "1", name: "Документ.docx", size: 20, folder: false }];
  const events = [
    {
      id: "e1",
      subject: "Среща",
      start: { dateTime: "2026-12-02T10:00:00" },
      end: { dateTime: "2026-12-02T11:00:00" },
      location: { displayName: "Teams" },
    },
  ];
  let call = 0;
  const service = createMicrosoftGraphService({
    fetchImpl: async () =>
      new Response(JSON.stringify({ value: call++ === 0 ? files : events }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  });
  assert.deepEqual(await service.listDriveFiles("token"), [
    {
      id: "1",
      name: "Документ.docx",
      size: 20,
      webUrl: "",
      modifiedAt: "",
      folder: false,
    },
  ]);
  assert.equal((await service.listCalendarEvents("token"))[0].location, "Teams");
});

test("Graph send is blocked until the person confirms", async () => {
  const service = createMicrosoftGraphService({
    fetchImpl: async () => {
      throw new Error("must not be called");
    },
  });
  await assert.rejects(
    service.sendMail("token", {
      subject: "Test",
      toRecipients: [{ emailAddress: { address: "a@example.com" } }],
    }),
    (error) =>
      error instanceof MicrosoftGraphError &&
      error.code === "CAPABILITY_CONFIRMATION_REQUIRED",
  );
});

test("Graph converts consent refusal into a machine-readable 403", async () => {
  const service = createMicrosoftGraphService({
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { code: "Forbidden" } }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
  });
  await assert.rejects(service.profile("token"), {
    status: 403,
    code: "MICROSOFT_GRAPH_CONSENT_REQUIRED",
  });
});
