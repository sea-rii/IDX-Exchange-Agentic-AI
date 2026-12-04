// WhatsApp entry point (handbook Week 10). OpenClaw runs this once per WhatsApp message.
//
// One message:  node whatsapp-assistant/scripts/whatsapp.ts --user '+15551234567' 'Find homes in Irvine'
// Raw reply:    add --raw to print the orchestrator reply without WhatsApp formatting
// Local chat:   node whatsapp-assistant/scripts/whatsapp.ts --repl
//               (type messages in the terminal and see exactly what WhatsApp would get)
// Options:      --no-llm  never ask the model to route, even if no rule matches
import { parseArgs } from "node:util";
import readline from "node:readline/promises";
import { orchestrate } from "../../orchestrator/scripts/orchestrate.ts";
import { buildOrchestratorDeps, closePool } from "./deps.ts";
import { onWhatsAppMessage, normalizeUser, type WhatsAppDeps } from "./handler.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    user: { type: "string", default: "whatsapp-local" },
    raw: { type: "boolean", default: false },
    repl: { type: "boolean", default: false },
    "no-llm": { type: "boolean", default: false },
  },
});

const userId = normalizeUser(values.user!);
const { deps: orchestratorDeps, store } = buildOrchestratorDeps({ noLlm: values["no-llm"] });

const waDeps: WhatsAppDeps = {
  orchestrate: (text, id) => orchestrate(text, id, orchestratorDeps),
  lastResults: (id) => store.get(id)?.lastResults,
};

async function reply(text: string): Promise<string> {
  if (values.raw) {
    try { return (await orchestrate(text, userId, orchestratorDeps)).reply; }
    catch (err) { return "Error: " + (err as Error).message; }
  }
  return onWhatsAppMessage(text, userId, waDeps);
}

async function main() {
  if (values.repl) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(`WhatsApp preview as user "${userId}". Type "exit" to quit.\n`);
    for (;;) {
      const line = (await rl.question("you › ")).trim();
      if (/^(exit|quit)$/i.test(line)) break;
      console.log("\n" + (await reply(line)) + "\n");
    }
    rl.close();
    return;
  }
  console.log(await reply(positionals.join(" ")));
}

main()
  .catch((err) => { console.log("Sorry, I hit an issue. Please try again."); console.error(err); process.exitCode = 1; })
  .finally(async () => { try { await Promise.resolve(closePool()); } catch { /* already closed */ } });