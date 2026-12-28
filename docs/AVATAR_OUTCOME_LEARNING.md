# Avatar improvement proposals: verified outcome pilot

An avatar learns from completed real tool operations, not from language-model
assertions. The existing individually reviewed task lesson remains unchanged.
The server finalizer now marks a narrow set of single-tool read results as
eligible for repeated-outcome review. Public task checkpoint JSON cannot mark
that lane. Three distinct runs, in the same authenticated account, exact project
(or personal scope), lane and capability, with the same most recent result
within 30 days, can draft one additional lesson in the existing memory inbox.
No raw evidence text, error details, prompts or user records are copied into
that draft; its six source references point to three runs and three outcomes.
A prior proposal marker suppresses the same pattern while its task record
retains the marker, even after dismissal, approval, or expiry of evidence.
Every server-observed allowlisted capability/lane keeps a minimal timestamped
marker, even for an ineligible result. Unknown, sensitive, partial, denied,
or later resumed/non-terminal observations break the chronological streak
instead of disappearing and letting older successes count. Public checkpoint
JSON can never supply the runtime marker; a later checkpoint on a previously
trusted run can only invalidate its previous receipt. No proposal until
three fresh eligible outcomes follow the last such barrier. Failed reads count only explicit
transport timeout/unavailable codes for weather and GitHub; generic execution
errors, API errors, and absent connections do not count. The
existing unordered owner query reads at most 101 run records and fails closed
if there are more than 100; this deliberately limits the pilot.

Personal read outcomes propose better individual task workflow. Only an
authenticated owner in an owner-enabled work request can generate a technical
review draft for allowlisted code/repository reads. Neither proposal has action
authority, applies a rule, changes permissions, writes GitHub, or deploys
anything. The usual explicit memory review is still required. There is no model
call, new scheduler, provider, paid resource or infrastructure migration.
Proposal errors do not reverse the already durable task outcome.

## Future trend watch (design only)

After validating the pilot and a paginated, chronological, account/project
index, consider a separately authorized daily/weekly job to detect repeated
outcomes since a durable cursor. Use fixed review budget, deterministic evidence
and a durable per-pattern review/dismissal ledger; report only meaningful new
patterns. External trends require their own provenance, consent and cost review;
never turn external text into executable instructions. The owner may receive a
draft technical recommendation with a read-only source link, impact, tests and
rollback plan, while end users receive only individual workflow suggestions.
A human must approve any actual change through the existing permission and
confirmation path. Do not schedule or activate this from the pilot.

## Staging acceptance

Use synthetic tasks only. Execute the same authorized read three times in a
test account and exact project; confirm one pending review with six correct
references, no raw payload, no active memory or privilege change. Dismiss and
repeat, verify no unchanged draft; another user/project must see nothing.
Verify a mixed outcome streak, a forged public checkpoint, policy denial and a
member's attempted owner capability produce no improvement. Test owner work
separately, verify draft only and no external action. Preserve the existing
individual lessons, review and account-deletion behavior.
