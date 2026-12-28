# ChatGPT plugin routing and runtime log consent (#902)

The existing ChatGPT connector accepts `ask_synchron_x` (legacy alias for
`ask_novarium`) with `question` and optional `sessionId`. Ordinary replies use
the configured AI provider and existing smart model selection, not a hardcoded
OpenAI request. The response identifies the attempted provider, requested model, and the
provider-reported model/alias if actually returned (otherwise null). An
attribution mismatch is an error. Only proven configuration/authentication/
model-unavailable rejection may use a single configured backup with a visible
fallback notice. Ambiguous HTTP 400/403/429, including safety or quota denial,
timeouts, uncertain network failure and budget denial never trigger a backup. The connector uses the existing provider configuration and credit
checks; nothing is provisioned or enabled by this change.

Runtime log reads are distinct from ordinary AI replies. A direct, explicit
request is recognized by the same strict intent parser as the owner-site
capability in #900. The protected connector branch requires an authenticated
owner, an active durable grant containing `synchron:audit.read`, and the
existing runtime-log tool switch. It uses the same bounded capability and
structured filters, without AI, planning, GitHub/Cloud Run diagnostics or
model fallback. The connector returns only the metadata receipt (source,
scope, timestamps, severities and counts), never payload text, even when the
request includes text. No log reply or question is saved in site history.
An ask-only token receives a scope denial before any model/cloud call.

**Current consent boundary:** the deployed ChatGPT resource at
`/mcp/chatgpt` advertises only `synchron:chatgpt.ask` and `offline_access`.
Its OAuth resource validation rejects an audit-read scope, including a combined
ask+audit scope. This change intentionally does not alter OAuth policy, grant
routes, existing tokens, IAM or tool switches. The combined-scope route test
uses synthetic authorized identity only. Existing connected ChatGPT clients
therefore cannot start reading infrastructure logs simply by updating code.

For real owner data, use the existing owner command center or a separately
authorized full MCP endpoint (`/mcp`, `read_runtime_logs` with
`synchron:audit.read` and verified owner rights). A client must explicitly
support and complete that separate consent; do not copy credentials or grant
extra access implicitly. If the ChatGPT resource itself must support this
action, review a separate least-privilege consent design and obtain owner
approval before changing OAuth scopes, client metadata or production settings.

Verification after separate approval and deployment: confirm actual authorized
resource and active owner grant, verify the existing switch, then request one
exact known Cloud Build ID and compare the metadata receipt against Cloud
Logging. Verify ask-only/member denial, no text in returned or persisted
results, and ordinary provider attribution. Automated tests mock provider and
logging calls and cannot establish deployed provider availability, real OAuth
client support, billing, cloud permission or successful live data access.

## Един и същ аватар и AI CORE

[AVATAR_CORE_CONTRACT.md](AVATAR_CORE_CONTRACT.md) е каноничният договор и за
съществуващия AI CORE / ChatGPT конектор. Чатът и пълният MCP използват
съществуващите planner, Task Orchestrator, Capability Engine и памет по
удостоверен акаунт; конекторът не е отделен аватар или копие на паметта.
Типизираният директен dispatch в сайта е първият проверим срез, а
специфичните MCP OAuth/scopes, разрешения, превключватели, потвърждения,
бюджет и по-строгият metadata-only резултат за логове остават непроменени.
Този договор не активира нови OAuth scopes, plugin настройки, постоянен
обратен канал към външен асистент или привилегирован достъп за потребители.
Реалната двупосочна съвместимост и всяка нова връзка са отделно приемане.
