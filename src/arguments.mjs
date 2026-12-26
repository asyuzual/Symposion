// External requests must be unambiguous before any client or setup action starts.
export const efforts = ["low", "medium", "high", "xhigh", "max"];

export function positive(value, name, upper = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(n) || n > upper)
    throw new Error("Invalid --" + name + ". Expected a positive integer up to " + upper + ".");
  return n;
}

export function checkClients(value) {
  const clients = ["codex", "antigravity", "claude-desktop", "claude-code"];
  if (value !== "all" && value.split(",").some(c => !clients.includes(c.trim().toLowerCase())))
    throw new Error("Invalid client. Choose all or " + clients.join(", ") + ".");
}

export function checkGuests(value) {
  if (!Array.isArray(value) || !value.length || value.some(g =>
    typeof g !== "string" || !/^[^\s:,]+(?::[^\s:,]+(?::[^\s,]+)?)?$/.test(g.trim())))
    throw new Error("Expected guests using runtime, handle:runtime or handle:runtime:model.");
}

// Only the flat field types used by launch and setup requests are supported.
export function checkArguments(args, { properties, required = [] }) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected an object.");
  for (const name of required) {
    if (!Object.hasOwn(args, name)) throw new Error("Missing argument " + name + ".");
  }
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) throw new Error("Unknown argument " + name + ".");
    const field = properties[name];
    if (value === null && field.nullable) continue;
    if (name === "guests") {
      checkGuests(value);
    } else if (field.type === "integer") {
      if (!Number.isSafeInteger(value) || value < field.minimum)
        throw new Error("Invalid " + name + ". Expected an integer of at least " + field.minimum + ".");
    } else if (typeof value !== field.type || (field.type === "string" && !value.trim()) ||
               (field.enum && !field.enum.includes(value))) {
      throw new Error("Invalid " + name + ". Expected " + (field.enum?.join(" or ") || field.type) + ".");
    }
  }
}
