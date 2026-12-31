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

## Stored grant diagnostics and refresh integrity

The owner list distinguishes a stored refresh token (not a live Google
verification), temporary access and its expiry, a missing or fenced exact
grant, invalid identity, missing data scope, and an unknown storage result.
Only a stored refreshable candidate may be newly selected for a persistent
connector connection. An existing temporary selection remains temporary and
never silently switches to another grant, even for the same verified subject.
During its last 60 seconds the access-only grant is unavailable to the
connector, matching the existing proactive refresh window.
If the exact grant expires, explicitly confirm the same verified profile with
its already approved scopes; no additional OAuth scope is requested. A label
or stored refresh token does not establish a successful live connection.

Every explicit refreshed identity must preserve the exact Google subject and
client/issuer identity; a returned scope cannot widen the stored grant. An
explicit narrower or empty scope is persisted as the actual decline, and a
forced restoration cannot claim the earlier permissions. A selected grant's
version may rotate on the same ID and verified subject; one bounded recheck
allows that exact replacement only while the selection and consent fence
remain unchanged. Any missing, changed or unknown grant remains unavailable;
no alternate subject/token is silently selected. Strict version reads
distinguish a genuinely missing row from an unreadable/unversioned existing
row. Diagnostic listing itself makes no provider request or OAuth change.

A successful stored-grant lookup does not prove that the provider will renew
it. A refresh response with the explicit OAuth error `invalid_grant` rejects
that exact stored grant; its version-conditional deletion prevents repeated
use. This does not establish why Google rejected it (for example expiration,
revocation or provider-side policy). A network error, rate limit, other token
endpoint error or malformed response instead leaves the stored grant intact
and returns temporary unavailability, without requesting another consent or
retrying the same request automatically. A later explicit tool request may
refresh normally if the grant is still valid.

If the selected main grant has been removed and the owner explicitly signs in
again with the very same verified Google subject/client, the previously
selected subject prevents an unrelated surviving browser profile from falsely
blocking the new consent. The new session and its consent fence are written
atomically against the prior choice revision; a concurrent choice or revoke
fails closed. This is not a silent restoration of an absent credential. It
requires a real verified sign-in; a durable refresh token may require the
existing explicit Google connect/consent screen. Once a durable grant exists,
refresh the owner panel's Google profile list and explicitly select the new
same-subject candidate. An unrelated profile is never automatically selected.
The ordinary live service read remains the final proof.
