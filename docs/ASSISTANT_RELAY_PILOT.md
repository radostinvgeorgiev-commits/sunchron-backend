# Owner assistant relay (synthetic round-trip only)

This is not a personal Dot API, a new memory, an event subscription or an AI model.
It is an opt-in **single-slot** synthetic acknowledgement in the existing task
collection. A direct owner-hash lookup replaces queue scans and pagination:
at most one active test per owner, no free text or arbitrary payload. The slot
is excluded from ordinary tasks and cannot be changed through generic task
notes/status/project actions. Account deletion includes it. Only synthetic nonce, timestamps, status and the internal OAuth grant reference
are kept; the grant reference is never returned. Expired or revoked-grant results
are never returned.
The next explicit test replaces the previous slot.

Owner uses the existing /panel API console (which asks for confirmation of
writes). /owner remains read-only and shows independently fetched status.

1. GET /api/tasks/assistant-relay. First state is `empty` with nonce null.
2. POST /api/tasks/assistant-relay using exactly
   `{"expectedNonce":null,"consent":true}` (or the exact previous nonce
   after completion, expiration or revocation). Confirm the write in the
   existing panel. Active tests cannot be overwritten.
3. An authenticated owner MCP client with existing read and tasks.write
   scopes explicitly calls `claim_assistant_relay_task({})`, then
   `complete_assistant_relay_task({nonce: "<exact returned nonce>"})`.
   Both are synthetic only, no model call. The same durable OAuth grant must
   claim and finish, with active grant/version and task version checked in
   the atomic transaction. Both grant and task deadlines are checked before
   and after the write; Firestore does not enforce a commit-time wall clock.
   A late commit is not acknowledged, and same-version cleanup is attempted
   without retry; result reads independently check deadlines and bound grant.
   A successful response is an authenticated
   connector acknowledgement only, NOT proof of particular Dot identity.
4. GET the state again, verify the expected `ack:<nonce>` and result in
   /owner. For uncertain writes, read status before retrying; no blind retry.
5. POST /api/tasks/assistant-relay/revoke with the exact current nonce
   `{"nonce":"..."}` and confirm in the panel. No old nonce can write
   a replacement, expired, revoked or foreign slot.

The tools are exposed through the existing AI CORE /mcp Capability Engine,
not the disabled MCP Events pilot /mcp/chatgpt. No new OAuth scope, event,
secret, setting, service or model is required. Existing task read/write
permission must already be granted; no automatic expansion. The tools only
appear in a connected client's catalog after that client refreshes discovery.
Current personal Dot does not expose them before deployment and authorized
refresh. Scheduled invocation and a real connector round-trip remain
unproven; do not activate any settings or claim they work merely because
local tests pass. No automatic polling, no external communications.
