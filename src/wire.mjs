// A single task and one terminal reply share a transport exchange. Correlation,
// source checks, receipts and version selection belong to the host, not the LLM.
export function makeFrame(goal, task, inputs = []) {
  const { id, checks, delegateTo, files, sources } = task;
  const frame = { v: 1, id, goal, task: task.task, checks };
  if (task.sliced) {
    if (!sources?.length) throw new Error("Missing approved source slices.");
    frame.task += "\nPartial source lines only. Do not open paths. Report missing context in g.";
  }
  if (delegateTo) frame.to = delegateTo;
  if (sources) frame.sources = sources;
  else if (files?.length) frame.files = files;
  if (inputs.length) frame.inputs = inputs.map(({id, body, summary, path, gap, request}) => ({
    id, ...(body == null ? { summary, path } : { body }),
    ...(gap && { gap }), ...(request && { request }),
  }));
  return frame;
}
