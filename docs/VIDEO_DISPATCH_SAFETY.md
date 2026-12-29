# Video dispatch safety: one generation attempt after acceptance

This changes only existing video generation error handling. The advertised
member price remains 100 units; no provider, payment plan, cloud resource,
scope or new billing terms are introduced. Existing owner non-debit path
remains unchanged.

An initial, explicit HTTP 401/403/404/429 refusal can use the existing alternate
provider; an explicit initial Vertex 404 can try its existing next model. An
initial 400 refusal is not a fallback. A 503/5xx, lost transport response or
malformed success is uncertain rather than a proven rejection. After an
interaction/operation is accepted, **any** later polling, download, timeout or
empty-result failure cannot start another generation or restore the reservation
automatically. Post-acceptance content refusal also requires reconciliation.
Only provably pre-dispatch or initial-rejected failures can attempt the existing
refund, and the reply says units were returned only if the refund reports true.

An uncertain result returns `VIDEO_OUTCOME_UNCERTAIN`, a no-store response,
provider and optional bounded opaque operation suffix, with explicit instruction
not to repeat until checked. The suffix is not the full project path or raw
provider response. It is an operator reconciliation hint, not proof of provider
completion or a durable polling queue. Existing provisional reservation and
provider billing are different records; the actual billing outcome must be
checked independently before resolving an uncertain reservation. This patch
does not add an automatic refund/reconciliation service or a persistent provider
job store. The browser also treats a lost HTTP response, proxy error or missing
typed receipt as uncertain, and blocks repeats of the same visible media card
or clip (including same-card group/short-yes or edited/retried originating
answer). A new scene UUID or changed description on the same originating card
does not bypass that barrier; independent pictures are not blocked. An
ephemeral marker on the originating retry turn survives text-only answers and
transport failures, so repeatedly editing/retrying that turn cannot clear it. An
already queued distinct scene is a previously authorized item, not an automatic
retry. A known initial rejection with confirmed refund, or owner non-debit,
remains retryable; an unconfirmed refund requires checking. A fresh page or an
explicit new request has no durable job reconciliation state: do not treat an
uncertain receipt as a safe retry. The initial reservation records the original
attempt; actual successful response reports its actual returned model.

Synthetic coverage uses only local mocked provider HTTP: accepted Gemini then
poll 404/429/503; accepted then failed download; initial transport loss, 503 or
malformed success; accepted Vertex then poll 404; known initial refusal and
pre-dispatch authentication failure; existing known initial 429/404 fallback;
member API receipt without raw project/path, and actual local browser script
fixtures for lost/non-JSON/5xx responses, closed retry buttons, safe rejection,
and the unresolved multi-scene join. No real video was requested, no
provider invoice or production integration was tested.
