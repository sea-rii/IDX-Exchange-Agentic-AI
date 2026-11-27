// Multi-agent orchestrator (handbook Week 9).
//
// One entry point for every message. It classifies the message, then sends it to one agent,
// or to several agents in parallel for a mixed request, and joins the answers into one reply.
//
//   "Find me affordable homes in Pasadena and tell me whether prices are rising."
//     -> propertySearchAgent + marketStatsAgent, in parallel, merged into one reply
import { classifyIntent, knowledgePart, type AgentName, type ChatFn, type Route, type SessionInfo } from "./intent.ts";
import type { AgentRegistry } from "./agents.ts";

export interface OrchestratorDeps {
  agents: AgentRegistry;
  sessionInfo: (userId: string) => SessionInfo;
  chat?: ChatFn; // only used when no routing rule matches
}

export interface OrchestratorResult {
  reply: string;
  route: Route;
}

export const HELP_REPLY = [
  "I'm not sure how to help with that. I can:",
  "• find homes for sale (\"3 bed condos in Irvine under $1.2M\")",
  "• show market trends (\"Are prices rising in Pasadena?\")",
  "• find listings like one you like (\"homes like MLS# 1142070303\")",
  "• explain terms and MLS fields (\"What does DOM mean?\")",
  "• draft a client email (\"email my client the Pasadena market stats\")",
].join("\n");

const SECTION_TITLES: Record<AgentName, string> = {
  search: "LISTINGS",
  recommend: "SIMILAR LISTINGS",
  market: "MARKET",
  knowledge: "DEFINITIONS",
  email: "EMAIL DRAFT",
};

const UNAVAILABLE: Record<AgentName, string> = {
  search: "Listing search isn't available right now.",
  recommend: "Recommendations aren't available right now.",
  market: "Market stats aren't available right now.",
  knowledge: "The document assistant isn't available right now.",
  email: "Email drafts aren't available right now.",
};

export interface SectionResult {
  agent: AgentName;
  text?: string;
  error?: string;
}

// The handbook's formatCombinedResponse(listings, stats), for any number of agents.
export function formatCombinedResponse(sections: SectionResult[]): string {
  return sections
    .map((s) => `${SECTION_TITLES[s.agent]}\n\n${s.text ?? UNAVAILABLE[s.agent]}`)
    .join("\n\n" + "─".repeat(24) + "\n\n");
}

export async function orchestrate(query: string, userId: string, deps: OrchestratorDeps): Promise<OrchestratorResult> {
  const text = query.trim();
  const route = await classifyIntent(text, deps.sessionInfo(userId), deps.chat);

  if (route.intent === "unknown") return { reply: HELP_REPLY, route };

  if (route.agents.length === 1) {
    const agent = route.agents[0];
    return { reply: await deps.agents[agent](text, userId), route };
  }

  // Mixed: every agent runs at the same time. If one fails, the others still answer.
  const settled = await Promise.allSettled(
    route.agents.map((agent) => {
      const part = agent === "knowledge" ? knowledgePart(text) : text;
      return deps.agents[agent](part, userId, { mixed: true });
    }),
  );
  const sections: SectionResult[] = settled.map((r, i) =>
    r.status === "fulfilled"
      ? { agent: route.agents[i], text: r.value }
      : { agent: route.agents[i], error: (r.reason as Error)?.message ?? String(r.reason) });
  return { reply: formatCombinedResponse(sections), route };
}