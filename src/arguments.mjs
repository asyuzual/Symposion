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

// Plans describe tasks, never where or whether to launch the clients.
const positiveInteger = { type: "integer", minimum: 1 };
const stringList = { type: "array", items: { type: "string" } };
export const teamPlanSchema = {
  type: "object", additionalProperties: false, required: ["goal", "tasks"],
  properties: {
    goal: { type: "string" },
    tasks: {
      type: "array", minItems: 1, maxItems: 32,
      items: {
        type: "object", additionalProperties: false, required: ["id", "guest", "task"],
        properties: {
          id: { type: "string", description: "Unique task ID and output filename, e.g. fix.mjs." },
          guest: { type: "string", description: "host for this chat, or runtime / handle:runtime[:model]." },
          task: { type: "string" },
          needs: { ...stringList, description: "Direct prerequisite task IDs." },
          delegateTo: { type: "string", description: "Send a specific request to a task listing this ID in needs." },
          files: { ...stringList, description: "Input paths relative to the workspace." },
          inlineFiles: { type: "boolean", description: "Send the listed small UTF-8 files in the task prompt to avoid separate file reads." },
          when: { type: "string", enum: ["gap","dispute"],
            description: "v1 leaf reviewer. gap runs on risk or failed expect. dispute also runs on conflicting or invalid boolean votes." },
          context: { type: "string", enum: ["auto", "summary", "full"], default: "auto",
            description: "How to include direct prerequisite results." },
        },
      },
    },
    concurrency: { ...positiveInteger, maximum: 8 }, maxCalls: positiveInteger,
    maxPromptBytes: positiveInteger, maxTotalBytes: positiveInteger,
  },
};

export const answersSchema = {
  type: "array", minItems: 1, maxItems: 32,
  items: {
    type: "object", additionalProperties: false, required: ["id", "summary", "body"],
    properties: {
      id: { type: "string" }, summary: { type: "string", maxLength: 240 }, body: { type: "string" },
      gap: { type: "string", maxLength: 1024 },
      request: { type: "string", maxLength: 399, description: "Required only when this host task has delegateTo." },
    },
  },
};

// Validate top-level fields. The team scheduler checks individual tasks and their dependencies.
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
    } else if (field.type === "array") {
      if (!Array.isArray(value) || value.length < (field.minItems ?? 0))
        throw new Error("Invalid " + name + ". Expected an array with at least " + (field.minItems ?? 0) + " items.");
      if (field.maxItems != null && value.length > field.maxItems)
        throw new Error("Invalid " + name + ". Expected at most " + field.maxItems + " items.");
    } else if (field.type === "integer") {
      if (!Number.isSafeInteger(value) || value < field.minimum)
        throw new Error("Invalid " + name + ". Expected an integer of at least " + field.minimum + ".");
      if (field.maximum != null && value > field.maximum)
        throw new Error("Invalid " + name + ". Expected at most " + field.maximum + ".");
    } else if (typeof value !== field.type || (field.type === "string" && !value.trim()) ||
               (field.enum && !field.enum.includes(value))) {
      throw new Error("Invalid " + name + ". Expected " + (field.enum?.join(" or ") || field.type) + ".");
    }
  }
}

export const specSchema = {
  type: "array", minItems: 1, maxItems: 24,
  description: "v1. Cover goal with exact quotes. Omit quote for one check, by for one task. expect tests a JSON delivery.",
  items: {
    type: "object", additionalProperties: false, required: ["check"],
    properties: {
      quote: { type: "string" }, check: { type: "string", maxLength: 320 }, by: stringList,
      expect: {
        type: "object", additionalProperties: false, required: ["id", "pointer", "equals"],
        properties: { id: {type:"string"}, pointer: {type:"string"}, equals: {type:["string","boolean","number","null"]} },
      },
    },
  },
};
export const proofSchema = {
  type: "array", minItems: 1, maxItems: 24,
  description: "One observation per check (1-based). Pass requires method and resolution of any reported gap.",
  items: {
    type: "object", additionalProperties: false, required: ["n", "result", "evidence"],
    properties: {
      n: { ...positiveInteger, maximum: 24 }, result: { type: "string", enum: ["pass","fail","unknown"] },
      scores: {type:"array",minItems:1,maxItems:32,description:"Host-measured scores for open deliverables.",
        items:{type:"object",additionalProperties:false,required:["id","passed","total"],
          properties:{id:{type:"string"},passed:{type:"integer",minimum:0},total:positiveInteger}}},
      truth: { type:"array", minItems:1, maxItems:128, items:{type:"boolean"}, description:"Optional independently verified labels for learning." },
      method: { type:"string" }, evidence: { type:"string" }, resolve: { type:"string" },
    },
  },
};
