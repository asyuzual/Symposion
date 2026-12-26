// In-memory simulation. Each entry represents a charge. No money moves.
export function ledger() {
  const charges = [];
  return {
    charge(requestId, deduplicate = false) {
      if (deduplicate && charges.includes(requestId)) return;
      charges.push(requestId);
    },
    entries() {
      return [...charges];
    },
  };
}
