# Smart Auto routing (phase 3 candidate)

This phase changes final text-model selection, not the avatar's tool permissions, persistent memory, device/browser execution, project control or Council. Existing deterministic/tool-only responses still return before final model invocation. Explicit picker and explicit Work-agent model behavior are preserved.

## Decision
- Configured Vertex family: Gemini 3.8 Flash stays the strong default; any image turn stays on Gemini rather than using a text-only open-model backup.
- Complex code text with a programmer specialist / coder Work agent / structured fenced code can select the already existing DeepSeek V4.1 Flash model in the same Google Cloud project, with the existing default one-unit chat price.
- A non-Vertex configured site default remains the primary; merely configuring premium external providers does not make Auto select them.
- No fan-out, no automatic additional Council, no new services or credentials. At most one configured backup in this final Auto model response. Only known configuration/auth/model rejection permits retry. Quota, spend/attempt limits, policy refusal, timeout, network or uncertain outcome do not trigger another attempt.
- The existing simple-Auto free-chat rule is retained: selecting DeepSeek for a complex Auto turn does not make that turn free merely because DeepSeek is an eligible manually selected economical model. Per-attempt public reservation/limits stay in the adapters; no change to costs or quota settings.
- Both browser chat and plugin use the same routing policy. Chat SSE completion adds requested model/provider, mode, reason and fallback metadata; existing provider/model fields continue to identify the actual answering adapter. Plugin structured content adds routingReason. Direct deterministic replies do not claim model routing.
- This is a conservative static policy. Configured credentials do not prove availability or quality. There is no live paid health test, model quality benchmark, latency scoring, per-model dynamic price registry, or learned routing in this change. The final completion route is covered; existing deterministic execution, intent planning, clarifications and Council are separate unchanged paths. Production rollout requires separate merge/deploy approval and verification.
