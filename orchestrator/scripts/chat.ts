// The single OpenClaw entry point (handbook Week 9). Every message goes through here.
//
// One message:   node orchestrator/scripts/chat.ts --user dashboard 'Find homes in Irvine'
// Show routing:  node orchestrator/scripts/chat.ts --route 'Find homes in Pasadena and are prices rising?'
//                (prints which agents would run, runs none of them, no API calls)
// Local chat:    node orchestrator/scripts/chat.ts --repl
//                (type messages in the terminal, no OpenClaw needed; type "exit" to quit)
// Options:       --show-route  also print the route above the reply
//                --no-llm      never ask the model to route, even if no rule matches
import { parseArgs } from "node:util";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parsePropertyQuery } from "../../nl-property-search/scripts/parser.ts";
import { searchActiveListings } from "../../mls-search/scripts/listings.ts";
import { query, closePool } from "../../mls-search/scripts/db.ts";
import { createFileStore } from "../../conversational-search/scripts/session.ts";
import { buildMarketReport } from "../../market-stats/scripts/report.ts";
import { loadIndex as loadListingIndex } from "../../semantic-search/scripts/store.ts";
import { embedTexts } from "../../semantic-search/scripts/embed.ts";
import { recommend } from "../../recommendations/scripts/engine.ts";
import { loadIndex as loadDocIndex } from "../../rag-assistant/scripts/store.ts";
import { chat, ragAnswer } from "../../rag-assistant/scripts/rag.ts";
import { createAgents, sessionInfo, AGENT_LABELS } from "./agents.ts";
import { classifyIntent, type Route } from "./intent.ts";
import { orchestrate, type OrchestratorDeps } from "./orchestrate.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The earlier skills load .env themselves. This is only a fallback.
if (!process.env.OPENAI_API_KEY) {
  try { process.loadEnvFile(path.join(ROOT, ".env")); } catch { /* no .env file */ }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    user: { type: "string", default: "local" },
    route: { type: "boolean", default: false },
    "show-route": { type: "boolean", default: false },
    "no-llm": { type: "boolean", default: false },
    repl: { type: "boolean", default: false },
  },
});

const userId = values.user!.trim() || "local";

// Same folder as the Week 4 skill, so a search started in either place carries over.
const store = createFileStore(path.join(ROOT, "conversational-search", "sessions"));

const agents = createAgents({
  store,
  parse: parsePropertyQuery,
  search: searchActiveListings,
  marketReport: (question) => buildMarketReport({ question }, query),
  async recommend(target, opts) {
    // The listing index is large, so it is only loaded when a recommendation is asked for.
    const index = loadListingIndex();
    if (!index || !index.items.length) {
      return "The listing index hasn't been built yet. Run: node semantic-search/scripts/build-index.ts";
    }
    return recommend(target, { index, query }, opts);
  },
  async rag(question) {
    const index = loadDocIndex();
    if (!index || !index.chunks.length) {
      return "The document index hasn't been built yet. Run: node rag-assistant/scripts/build-index.ts";
    }
    return ragAnswer(question, {
      index,
      embed: async (t) => (await embedTexts([t], { model: index.model, dims: index.dims })).vectors[0],
      chat,
    });
  },
});

const deps: OrchestratorDeps = {
  agents,
  sessionInfo: (id) => sessionInfo(store, id),
  chat: values["no-llm"] ? undefined : (system, user) => chat(system, user),
};

const describeRoute = (r: Route) =>
  `[route] ${r.intent}` +
  (r.agents.length ? ` → ${r.agents.map((a) => AGENT_LABELS[a]).join(" + ")}` : "") +
  ` (${r.reason})`;

function explain(err: unknown): string {
  const e = err as { code?: string; message?: string };
  if (e.code === "ECONNREFUSED") return "Can't reach MySQL. Is it running? Try: brew services start mysql";
  if (e.code === "ER_ACCESS_DENIED_ERROR") return "MySQL login failed. Check MYSQL_USER and MYSQL_PASSWORD in .env";
  return "Error: " + e.message;
}

async function answer(text: string, showRoute: boolean): Promise<string> {
  const { reply, route } = await orchestrate(text, userId, deps);
  return showRoute ? `${describeRoute(route)}\n\n${reply}` : reply;
}

async function main() {
  if (values.repl) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(`Local chat as user "${userId}". Type "exit" to quit.\n`);
    while (true) {
      const line = (await rl.question("You: ")).trim();
      if (!line) continue;
      if (line === "exit" || line === "quit") break;
      try { console.log("\n" + (await answer(line, true)) + "\n"); }
      catch (err) { console.log("\n" + explain(err) + "\n"); }
    }
    rl.close();
    return;
  }

  const text = positionals.join(" ").trim();
  if (!text) {
    console.error("Usage: node orchestrator/scripts/chat.ts --user <id> '<message>'");
    process.exitCode = 1;
    return;
  }
  if (values.route) {
    // Routing only: no agent runs. The model is not asked either, unless no rule matches.
    console.log(describeRoute(await classifyIntent(text, sessionInfo(store, userId), deps.chat)));
    return;
  }
  console.log(await answer(text, values["show-route"]!));
}

try {
  await main();
} catch (err) {
  console.error(explain(err));
  process.exitCode = 1;
} finally {
  await closePool();
}