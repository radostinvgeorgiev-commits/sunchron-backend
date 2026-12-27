# Librarian review

“Провери библиотеката” and the authenticated, no-store library review route remain available.
They read one owner-scoped Firestore page per collection view (profile and
automatic memory, up to 250 inspected records each, with one additional row
per view to indicate truncation). The report discloses a limited sample and
unknown timestamps. It does not process history, search outside the account,
or call a model. Old means not recently dated, not incorrect. Overlap and
negation are heuristic cues, not verified contradictions.

Only the first ten findings of each kind are displayed, with the selected
memory records, safe source categories (no external reference IDs), dates and
confidence. Candidate IDs are local to the report. Internal cache fingerprints
are not returned. No candidate can itself write a memory, delete history,
change permissions, or modify another memory. The manual review creates no
persistent review records. The chat command persists only a count-based receipt.
The current app declares the transient-reply protocol and keeps excerpts visible
only in the current turn, excluding them from later chat context, actions and
conversation export. Already-open legacy clients receive counts only; refresh
the app to inspect excerpts. Original memory records are still available in
the person's own memory and ordinary data export. Mixed Firestore owner fields
fail closed, and review record identifiers are local to the current report.

## Follow-up: background reviews

No background worker, new collection or scheduler is added in this change.
A separate implementation must define opt-in by exact account, owner-scoped
review metadata, bounded retention, account deletion/export coverage, and
source revision revalidation before any proposed finding is shown. It should
reuse an existing authenticated scheduler, with bounded paging, durable retry
and deduplication, and no model calls. No activation or delivery is configured.
