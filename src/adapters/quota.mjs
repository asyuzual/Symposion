export class QuotaExhaustedError extends Error {
  constructor(runtime, message, { resetAt = null, rawDetail = "" } = {}) {
    super(message);
    this.name = "QuotaExhaustedError";
    this.code = "QUOTA_EXHAUSTED";
    this.runtime = runtime;
    this.resetAt = resetAt;
    this.rawDetail = rawDetail;
  }
}

export function detectQuotaError(text) {
  const s = String(text || "");
  if (
    /\b(429|rate[ _-]?limit|usage[ _-]?limit|quota[ _-]?exceeded|quota[ _-]?exhausted|hit your .*limit|out of quota|resource_exhausted|too many requests|limit reached)\b/i.test(
      s
    )
  ) {
    const resetMatch =
      s.match(
        /reset(?:s|ting)?\s*(?:at|in)?\s*([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z|[0-9]+\s*(?:m|min|minutes|h|hr|hours|s|sec|seconds))/i
      ) || s.match(/retry[- ]after[:\s]+([0-9]+)/i);
    return {
      isQuota: true,
      resetAt: resetMatch ? resetMatch[1] : null,
    };
  }
  return { isQuota: false, resetAt: null };
}
