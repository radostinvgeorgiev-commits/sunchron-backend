# Read-only regional Cloud Run inventory

The existing owner-scoped `get_google_cloud_project_diagnostics` reports a
separate `checks.cloudRun.inventory` projection for its configured current
Google Cloud project, **europe-west1 only**. No new tool, authentication path,
permission or infrastructure. The existing per-service readiness check and
other diagnostics stay unchanged. The configured canonical flag identifies the
service already selected by the diagnostic, not a discovery of domain mappings.

Two fixed GET lists to Cloud Run Admin v2 (`services` and `jobs`) request only
resource name, creation/update time, terminal condition/state transition time,
latest ready/created revisions and observed generation/traffic, or latest job
execution reference/state/time. A response field mask excludes templates,
configuration/environment values, secret references, service-account identities,
URLs, labels, condition message prose and IAM. Projection repeats that strict
allowlist even if an upstream includes extra fields. Project number aliases are
accepted only if Resource Manager echoes the exact configured projectId with its numeric project name. No arbitrary
region/project/filter/URL input. No list, stop or delete command for the user;
no invocation, no configuration mutation, no new IAM rights. Runtime permission
to list is unverified until a real owner diagnostic returns the inventory.

Each type gets at most two pages of 20 resources in parallel within one bounded
8-second read budget shared with the existing latency projection (or less if existing diagnostics timeout is smaller). Inventory starts as soon as the existing project identity check finishes and does not wait for latency.
Truncated/repeated/invalid page, duplicate or wrong-scope resource identity,
partial unreachable response, timeout or permission denial makes that type
unavailable, **without** an incomplete list or fabricated zero. The other type
may still have an independently complete count. Unknown resource condition or
optional state remains unknown, not green/red. A job condition is its definition's
reconciliation state, distinct from latest execution completion status; a missing
execution reference doesn't prove the job never ran. A service's failed
reconciliation can coexist with the last represented revision allocation.
Traffic status is per-service control-plane revision allocation only; no fallback
to desired traffic, inferred 100%, cross-service percentages or real request
volume. Transient/unknown allocation is unavailable; last-reconciled is labelled.
A complete inventory alone is not evidence that an idle resource is unnecessary,
that a failed item is safe to remove, that an allocation receives requests, or
that an item costs money. Domain mappings, usage, schedules, costs and dependencies
require separate read-only verification and separate approval before changes.

See official [services.list](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/list),
[jobs.list](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/list),
[Service](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services),
[Job/ExecutionReference](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs),
[Condition](https://docs.cloud.google.com/run/docs/reference/rest/v2/Condition) and
[response field masks](https://docs.cloud.google.com/apis/docs/system-parameters).
Local guarded tests use synthetic list pages and do not establish actual resource
statuses or project list permissions.
