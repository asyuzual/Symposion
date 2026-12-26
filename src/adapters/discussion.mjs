// Bound a model's view without changing the human transcript or its read cursor.
export function snapshot(store, id) {
  const room = store.loadRoom(id);
  if (room.pins.length) store.assertPinsUnchanged(room);
  const messages = room.seq ? store.readMessages(id, { limit: 0 }).filter(m => m.seq <= room.seq) : [];
  // A manual blind contribution joins the round without changing its boundary.
  const opening = messages.findLast(m => m.blindRound && m.provenance?.roundAfter != null);
  return { room, messages, opening };
}

export function discussionView({ room, messages, opening }, handle, { blindRound, directed }, batch) {
  const after = opening?.provenance?.roundAfter ?? 0;
  const visible = messages.filter(m => m.seq > after);
  const seat = visible.some(m => m.from === handle && m.blindRound);
  if (blindRound) {
    // A single missing seat can join an existing intake. A repeat starts afresh.
    const restart = opening ? batch || seat : messages.some(m => m.provenance?.attemptId || (batch && m.blindRound));
    return { room, history: [], roundAfter: restart ? room.seq : after };
  }

  let through = room.seq;
  const review = seat && !directed && ["debate", "review"].includes(room.mode);
  if (review) {
    // The first reviewer sets the cutoff. Repeating a seat starts the next pass.
    // A manual post or explicit handoff starts a new exchange.
    const cutoff = visible.at(-1)?.provenance?.reviewThrough;
    if (cutoff != null && !visible.some(m => m.seq > cutoff &&
      (m.from === handle || m.provenance?.reviewThrough !== cutoff))) through = cutoff;
  }
  const history = visible.filter(m => m.seq <= through);
  const reset = after > 0 && !history.some(m => m.from === handle && m.provenance?.attemptId);
  if (!after && !review) return { room, history, reset };

  // An earlier review can both add an objection and close an existing one.
  const ledger = {};
  for (const [key, entries] of Object.entries(room.ledger)) {
    ledger[key] = entries.filter(e => e.seq > after && e.seq <= through).map(e =>
      (e.resolution ?? e.answer)?.seq > through ? { ...e, status: "open" } : e);
  }
  return { room: { ...room, seq: through, ledger }, history, reset,
    reviewThrough: review ? through : undefined, scoped: true };
}
