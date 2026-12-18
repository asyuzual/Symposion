// Optional official SDK with an empty streaming input: never submit a message.
import { query } from "@anthropic-ai/claude-agent-sdk";
const controller = new AbortController();
let release;
const wait = new Promise(resolve => { release = resolve; });
async function* noPrompt() { await wait; }
const timer = setTimeout(() => { controller.abort(); release(); }, 7500);
let session;
try {
  session = query({ prompt: noPrompt(), options: {
    pathToClaudeCodeExecutable: process.argv[2],
    abortController: controller, persistSession: false, settingSources: [],
    mcpServers: {}, strictMcpConfig: true, tools: [], permissionMode: "default",
    settings: { disableAllHooks: true }, env: process.env
  } });
  const models = await session.supportedModels();
  process.stdout.write(JSON.stringify(models.map(m => ({ id: m.value, label: m.displayName }))));
} finally {
  clearTimeout(timer);
  release();
  session?.close();
  controller.abort();
}
