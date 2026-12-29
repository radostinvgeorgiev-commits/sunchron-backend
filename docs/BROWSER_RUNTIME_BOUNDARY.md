# Existing browser panel and execution boundary (Tasks 13/14/23)

**Implemented here:** the existing browser panel is a manual, local iframe preview. Its separate terminal link launches Google Cloud Shell in a new tab only from the canonical owner work center; Google independently checks access. It does not expose a terminal, shared browser cookie jar, remote desktop, browser agent or Codespace inside NovariumAI. A page may refuse embedding; this is not an SSRF-safe server proxy or virtual-browser network sandbox.

The panel clears tabs/iframes, local-file DOM and private list results on close, logout/sign-in, detected same-origin account change, and page exit. It invalidates asynchronous responses and aborts in-flight fetch/FileReader where possible; the chat draft is independent. For its existing `/api/task-runs` and `/api/knowledge-files` list requests, the panel sends the same opaque server-issued account/provider/role comparison marker used by dictation. Those endpoints compare it with authenticated `req.owner` before reading; a mismatch is 409, not a read of the other account. The marker is not authority, OAuth, or a credential. The browser uploads list is passive: it no longer duplicates the dedicated Library/Files management entry or hands off to its separate dialog without the panel binding. The panel also no longer duplicates the Tools/Plugins entry or launches its separate permissions drawer. The dedicated Library and Tools entry points are unchanged; their own account-change lifecycle is outside this patch and should be audited separately. Existing authenticated clients lacking this optional comparison header continue using their existing account boundaries. Same-origin storage events are not universal cross-origin logout or session monitoring; the header fences the actual new read. No new resource, endpoint, permissions or quota.

**Available existing pieces:** `/api/code-workspace` is owner work-center + authorized GitHub session; `codeWorkspaceSource.js` reads exact repository/base and checks syntax without executing project code. `codeTaskService.js` prepares review and writes a PR only after confirmation through the existing GitHub adapter. This is not a running Codespace. `webSearchService.js` uses metered provider grounding, not actual DOM actions. `/api/workspaces` persists preferences/project state; task runs and personal skill receipts are existing durable services, not evidence that an external browser ran. `tests/ui/synthetic_browser_worker.py` is a real Chromium local fixture-only proof, not a deployed service. The Playwright MCP catalog entry remains candidate-only with no action authority.

**One canonical backend, optional future worker:** keep identity, permissions, confirmation, task/lease/occurrence and verified result/artifact persistence in the existing Core. Do not copy memory or grant project rights to public users. If a browser runner/runtime is approved later, Core invokes one isolated least-privilege worker per job (no secret/metadata access, arbitrary shell, shared profile or unrestricted network), verifies typed receipts against current lease and artifact digest, and handles cancel/deadline. Real browser or Codespaces activation requires separately approved runtime/credentials/budget and infrastructure egress enforcement (DNS/redirect/subresources/WebSocket/private addresses), cross-tenant negatives, explicit action consent and actual device/production evidence; no claim of activation in this patch.

**Acceptance:** `tests/panelReadBinding.test.js` mounts the real two list routers and authenticated synthetic identities; `tests/ui/browser-panel-account.mjs` uses the real browser panel and those routers with fixture content, real same-origin second-tab identity change, stale-cookie A→B/role denial before reads, delayed result and logout cleanup, owner/member launch visibility and preserved draft. No remote site, actual private data, provider calls, spend or terminal is invoked.

## Bounded owner computer action: syntax-only check

The existing code-workspace panel has an explicit per-file syntax action,
independent of AI plan preparation. It accepts only the configured repository
and one bounded allowlisted ordinary JS/JSON source path. It reads the exact
current main SHA, full non-truncated tree and exact blob (including root
package mode for .js; nested package cases are refused). Path, size, mode,
tree SHA, Git blob digest and UTF-8 bytes must agree. The existing parser runs
with empty environment, no output/stderr exposure, a 5-second timeout and no
project code execution, dependency installation or model. Unsupported or
uncertain results fail closed; an invalid syntax is a real negative verdict.

The existing owner/work-center and active authorized GitHub-session gates
apply, with code.read/code.analyze switch revalidation before reading,
checking and returning. The result is a short receipt containing configured
repo, pinned main SHA, path, Git blob SHA, SHA-256, parser mode, verdict and
timestamp; it is not a task completion, runtime test, autonomous browser or
proof of deployed code. The receipt is shown only in the existing code
workspace, discarded on close/account change, and not persisted as memory or
task success. No GitHub write, AI model, browser runtime, new rights/service,
resource or billing change. Real local Node parser tests use synthetic mocked
GitHub reads and actual mounted owner/auth route; UI fixture uses jsdom, not
a physical browser. Existing terminal/browser runtime boundary remains.
