// Wires the Week 9 orchestrator to the real agents (same wiring as orchestrator/scripts/chat.ts).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePropertyQuery } from "../../nl-property-search/scripts/parser.ts";
import { searchActiveListings } from "../../mls-search/scripts/listings.ts";
import { query, closePool } from "../../mls-search/scripts/db.ts";
import { createFileStore, type SessionStore } from "../../conversational-search/scripts/session.ts";
import { buildMarketReport } from "../../market-stats/scripts/report.ts";
import { loadIndex as loadListingIndex } from "../../semantic-search/scripts/store.ts";
import { embedTexts } from "../../semantic-search/scripts/embed.ts";
import { recommend } from "../../recommendations/scripts/engine.ts";
import { loadIndex as loadDocIndex } from "../../rag-assistant/scripts/store.ts";
import { chat, ragAnswer } from "../../rag-assistant/scripts/rag.ts";
import { createAgents, sessionInfo } from "../../orchestrator/scripts/agents.ts";
import type { OrchestratorDeps } from "../../orchestrator/scripts/orchestrate.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The earlier skills load .env themselves. This is only a fallback.
if (!process.env.OPENAI_API_KEY) {
  try { process.loadEnvFile(path.join(ROOT, ".env")); } catch { /* no .env file */ }
}

export { closePool };

export function buildOrchestratorDeps(opts: { noLlm?: boolean } = {}): { deps: OrchestratorDeps; store: SessionStore } {
  // Same session folder as Weeks 4 and 9, so each WhatsApp number keeps its own search.
  const store = createFileStore(path.join(ROOT, "conversational-search", "sessions"));

  const agents = createAgents({
    store,
    parse: parsePropertyQuery,
    search: searchActiveListings,
    marketReport: (question) => buildMarketReport({ question }, query),
    async recommend(target, recOpts) {
      // The listing index is large, so it is only loaded when a recommendation is asked for.
      const index = loadListingIndex();
      if (!index || !index.items.length) {
        return "The listing index hasn't been built yet. Run: node semantic-search/scripts/build-index.ts";
      }
      return recommend(target, { index, query }, recOpts);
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
    chat: opts.noLlm ? undefined : (system, user) => chat(system, user),
  };
  return { deps, store };
}