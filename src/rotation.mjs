const CACHED_WEIGHT = 0.25; // Heuristic token-burden weight for warm cache (latency/attention proxy, NOT billing).
const COLD_FACTOR = 1.5;
const SNAPSHOT_MARGIN = 0.25;
const MIN_TURNS = 3;
const MIN_REMAINING = 2;

function estimateSavings(x) {
  const marginCost = COLD_FACTOR * x.cold + SNAPSHOT_MARGIN * x.live;
  if (x.remaining === 0) {
    return Math.round(-(marginCost + x.live)) || 0;
  }
  // A fresh session still pays for system instructions. Count only the
  // reclaimable prefix and conservatively assume its cache hits survive.
  // Hard capacity and watermark decisions always use the full window.
  const reclaimable = Math.max(0, x.window - (x.fixed ?? 0));
  const inCache = Math.min(x.cached, reclaimable);
  const uncached = reclaimable - inCache;
  const effectiveWindow = uncached + CACHED_WEIGHT * inCache;

  // Only turn one uses the observed cache split. Both prefixes are assumed warm thereafter.
  const turn1Gain = effectiveWindow - (x.live - x.delta);
  const futureTurnGain = CACHED_WEIGHT * (reclaimable + x.delta - x.live);
  const benefit = turn1Gain + (x.remaining - 1) * futureTurnGain;

  return Math.round(benefit - marginCost) || 0;
}

export function rotate(x) {
  if (!x.hasSession) {
    return { action: "start", reason: "no_session", savings: 0 };
  }
  if (!x.compatible) {
    return { action: "switch", reason: "incompatible", savings: estimateSavings(x) };
  }
  if (x.compacted) {
    return { action: "switch", reason: "compacted", savings: estimateSavings(x) };
  }
  if ((x.window + x.delta) * 10 >= x.limit * 9) {
    return { action: "switch", reason: "hard_limit", savings: estimateSavings(x) };
  }
  if (!x.boundary) {
    return { action: "stay", reason: "not_boundary", savings: 0 };
  }
  if (x.unstable) {
    return { action: "stay", reason: "unstable", savings: 0 };
  }
  if (x.turns < MIN_TURNS) {
    return { action: "stay", reason: "cooldown", savings: 0 };
  }
  if (x.remaining < MIN_REMAINING) {
    return { action: "stay", reason: "short_horizon", savings: 0 };
  }
  if (x.window * 2 < x.limit) {
    return { action: "stay", reason: "below_watermark", savings: 0 };
  }

  const savings = estimateSavings(x);
  if (savings <= 0) {
    return { action: "stay", reason: "low_roi", savings: 0 };
  }
  return { action: "switch", reason: "positive_roi", savings };
}
