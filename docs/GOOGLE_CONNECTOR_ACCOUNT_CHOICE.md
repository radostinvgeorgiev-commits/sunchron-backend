# Owner's Google account for AI CORE

Browser Google Sign-in is host-local; it does not select a Google account
for the cookie-less AI CORE connector. When two verified subjects exist, the
connector must not pick the latest account. Browser restoration is unchanged.

From the already authenticated owner work center on cloudaicore.com /panel:
1. Use “Google профили за AI CORE” in the API console (GET
   /api/google/connector-account). The bounded tenant-indexed list shows
   masked verified email labels, subject suffixes, opaque version-bound
   choice handles and the selection revision. It never shows token/session
   identifiers or access credentials. No provider request or OAuth flow is
   made. Labels identify candidates for the owner; they are not authorization.
2. Select the intended personal profile (not the other account) with the button
   below the returned list. The existing API console prepares and confirms the
   exact POST
   /api/google/connector-account with exactly:
   `{"choiceId":"<selected exact handle>","expectedRevision":"<GET revision>","consent":true}`.
   The existing panel asks before sending the write. Refresh on conflict.
3. GET again; selectedValid means the stored verified main grant is eligible,
   NOT a live Google permission check. Actual services still enforce existing
   granted scopes and provider authentication. Switch at any time using
   current handles/revision. To stop Google use by AI CORE only, POST
   /api/google/connector-account/revoke with
   `{"expectedRevision":"<GET revision>","consent":true}`.
   This blocks connector use without revoking any Google account or deleting
   its grants, and even a single remaining grant cannot be silently chosen.

The existing tenant consent fence row carries a connector-only selection,
with atomic create/updateTime, and exact candidate grant-version dependency.
The selection stores the verified subject/client hash and internal session
id, never exposed. A verified replacement of that exact main session carries
the choice atomically; an unrelated login cannot change the choice. A
selected denied, expired, missing, revoked or unverified grant is unavailable;
the connector does not fall back to another grant. Existing old deployments
without a choice retain the original one-subject behavior; multiple subjects
remain pending. A full explicit Google disconnect blocks any prior choice.
Cookie restoration and other Google accounts are unchanged.

Selection is checked before each cookie-less owner connector lookup. A
concurrent switch/revoke aborts an in-progress lookup when observed; it cannot
undo a provider call already authorized and in flight. Existing Google write
confirmations are session-fingerprint-bound, so a change cannot redirect a
prepared Gmail/contact/calendar write to another grant. No additional Google
scope is requested. This is not a new token, sign-in or permission grant.
