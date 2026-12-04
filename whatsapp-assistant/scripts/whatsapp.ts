// WhatsApp entry point (handbook Weeks 10–11). OpenClaw runs this once per WhatsApp message.
//
// One message:  node whatsapp-assistant/scripts/whatsapp.ts --user '+15551234567' 'Find homes in Irvine'
// Raw reply:    add --raw to print the reply without WhatsApp formatting
// Local chat:   node whatsapp-assistant/scripts/whatsapp.ts --repl
//               (type messages in the terminal and see exactly what WhatsApp would get)
// Options:      --no-llm  never ask the model to route, even if no rule matches
//
// Week 11: every message goes to the email agent first. It answers email requests
// ("send the weekly market report for Pasadena to ...", "SEND K7QF") and anything else goes
// to the Week 9 orchestrator like before.
import { parseArgs } from "node:util";
import readline from "node:readline/promises";
import { orchestrate } from "../../orchestrator/scripts/orchestrate.ts";
import { buildOrchestratorDeps, closePool } from "./deps.ts";
import { onWhatsAppMessage, normalizeUser, type WhatsAppDeps } from "./handler.ts";
import { buildEmailAgentDeps } from "../../email-agent/scripts/deps.ts";
import { handleEmailMessage } from "../../email-agent/scripts/handler.ts";
import { safeLog } from "../../email-agent/scripts/guardrails.ts";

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
const emailDeps = buildEmailAgentDeps(store);

// Email agent first, then the orchestrator.
async function route(text: string, id: string): Promise<{ reply: string }> {
  const emailReply = await handleEmailMessage(text, id, emailDeps);
  if (emailReply !== null) return { reply: emailReply };
  return orchestrate(text, id, orchestratorDeps);
}

const waDeps: WhatsAppDeps = {
  orchestrate: route,
  lastResults: (id) => store.get(id)?.lastResults,
  log: (message, err) => safeLog(message, err), // passwords and API keys are never printed
};

async function reply(text: string): Promise<string> {
  if (values.raw) {
    try { return (await route(text, userId)).reply; }
    catch (err) { return "Error: " + (err as Error).message; }
  }
  return onWhatsAppMessage(text, userId, waDeps);
}

async function main() {
  if (values.repl) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(`WhatsApp preview as user "${userId}". Type "exit" to quit.\n`);
    for (;;) {
      let line: string;
      try {
        line = (await rl.question("you › ")).trim();
      } catch {
        break; // Ctrl+C or Ctrl+D closes the chat quietly
      }
      if (!line) continue;
      if (/^(exit|quit)$/i.test(line)) break;
      console.log("\n" + (await reply(line)) + "\n");
    }
    rl.close();
    return;
  }
  console.log(await reply(positionals.join(" ")));
}

main()
  .catch((err) => { console.log("Sorry, I hit an issue. Please try again."); safeLog("Error:", err); process.exitCode = 1; })
  .finally(async () => { try { await Promise.resolve(closePool()); } catch { /* already closed */ } });