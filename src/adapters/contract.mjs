// A runtime is a client, not a model. Only trusted, installed code supplies clients.
const nonempty = value => typeof value === "string" && value.trim().length > 0;

export function defineAdapter({ id, provider, vendor, resume, edit, runTurn }) {
  if (!nonempty(id) || !/^[a-z][a-z0-9-]{0,39}$/.test(id) ||
      ["human", "agy", "peer", "constructor"].includes(id)) {
    throw new TypeError("Invalid or reserved adapter id: " + id);
  }
  if (![provider, vendor].every(nonempty) || typeof runTurn !== "function" ||
      typeof resume !== "boolean" || typeof edit !== "boolean") {
    throw new TypeError(id + ": expected provider, vendor, resume, edit and runTurn");
  }
  return Object.freeze({ id, provider, vendor, resume, edit, async runTurn(request) {
    if (request.access !== "read" && !(edit && request.access === "edit"))
      throw new Error(id + ": unsupported access");
    if (request.sessionId && !resume) throw new Error(id + ": cannot resume");
    const result = await runTurn(request);
    if (id === "antigravity" && result?.asyncConversation && request.viaConversationService) return result;
    if (!nonempty(result?.text)) throw new Error(id + ": missing final reply");
    if (result.vendor != null && result.vendor !== vendor) throw new Error(id + ": vendor mismatch");
    for (const field of ["sessionId", "model"]) {
      if (result[field] != null && !nonempty(result[field])) throw new Error(id + ": invalid " + field);
    }
    if (result.usage != null) {
      const u = result.usage;
      const counts = [u.inputTokens, u.outputTokens, u.cachedInputTokens ?? 0,
        u.reasoningOutputTokens ?? 0, u.cacheWriteTokens ?? 0];
      if (!["turn_delta", "thread_cumulative"].includes(result.usageScope) ||
          counts.some(n => !Number.isSafeInteger(n) || n < 0) ||
          counts[2] + counts[4] > counts[0]) throw new Error(id + ": invalid usage");
    }
    return { ...result, vendor };
  }});
}
