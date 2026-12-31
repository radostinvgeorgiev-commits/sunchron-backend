// Token usage of every successful AI call is handed to one recorder, set at
// startup (aiSpendService). It must never break or slow down a reply.
// Vertex Gemini reports from its adapter, so every caller is counted; the
// other providers report from novariumService.js.
let aiUsageRecorder = null;
export function setAiUsageRecorder(recorder) {
  aiUsageRecorder = typeof recorder === "function" ? recorder : null;
}
export function reportAiUsage(provider, model, inputTokens, outputTokens) {
  return withUsage({ provider, model }, inputTokens, outputTokens).usage;
}
export function withUsage(result, inputTokens, outputTokens) {
  const usage = {
    inputTokens: Math.max(0, Number(inputTokens) || 0),
    outputTokens: Math.max(0, Number(outputTokens) || 0),
  };
  if (!usage.inputTokens && !usage.outputTokens) return result;
  if (aiUsageRecorder) {
    try {
      Promise.resolve(
        aiUsageRecorder({ provider: result.provider, model: result.model, ...usage }),
      ).catch(() => {});
    } catch {
      // usage accounting is best effort
    }
  }
  return { ...result, usage };
}
