// The agent registry (handbook Week 9). Each agent wraps a skill from an earlier week:
//
//   propertySearchAgent  -> Week 4 handleMessage()     (rets_property, remembers filters)
//   marketStatsAgent     -> Week 5 buildMarketReport() (california_sold trends and comps)
//   recommendationAgent  -> Week 7 recommend()          (similar listings with comp checks)
//   ragAgent             -> Week 8 ragAnswer()          (terms, fields, saved summaries)
//   emailDraftAgent      -> new, uses the agents above  (client email drafts)
//
// The real skill functions are passed in (AgentDeps), so the tests can use fakes.
import type { PropertyFilters } from "../../nl-property-search/scripts/parser.ts";
import { formatListingCard } from "../../mls-search/scripts/format.ts";
import { handleMessage, describeFilters, PAGE_SIZE, type Deps as SearchDeps } from "../../conversational-search/scripts/agent.ts";
import { type SessionStore, type UserSession, SESSION_TIMEOUT_MS } from "../../conversational-search/scripts/session.ts";
import { type AgentName, type SessionInfo, NO_SESSION, findTarget, ordinalRef, marketSignal, searchSignal } from "./intent.ts";
import { buildEmail, cleanForEmail, findRecipient, type EmailSection } from "./email.ts";

export interface AgentOptions {
  mixed?: boolean; // part of a mixed request: show results now instead of asking follow-ups
}

export type Agent = (query: string, userId: string, opts?: AgentOptions) => Promise<string>;
export type AgentRegistry = Record<AgentName, Agent>;

export interface AgentDeps {
  store: SessionStore; // the Week 4 session files, shared with the search skill
  parse: SearchDeps["parse"]; // Week 2 parsePropertyQuery
  search: SearchDeps["search"]; // Week 3 searchActiveListings
  marketReport: (question: string) => Promise<string>; // Week 5
  recommend: (target: string, opts: { topK: number; sameType: boolean }) => Promise<string>; // Week 7
  rag: (question: string) => Promise<string>; // Week 8
}

// The Week 4 session, or null if there isn't one or it timed out.
export function readSession(store: SessionStore, userId: string, now = Date.now()): UserSession | null {
  const s = store.get(userId);
  return s && now - s.updatedAt < SESSION_TIMEOUT_MS ? s : null;
}

export function sessionInfo(store: SessionStore, userId: string): SessionInfo {
  const s = readSession(store, userId);
  if (!s) return NO_SESSION;
  return { activeSearch: true, waitingOnAnswer: !!s.pending, hasResults: !!s.lastResults?.length };
}

export function createAgents(d: AgentDeps): AgentRegistry {
  const searchDeps: SearchDeps = { store: d.store, parse: d.parse, search: d.search };

  // ---------- propertySearchAgent ----------
  async function propertySearchAgent(query: string, userId: string, opts: AgentOptions = {}): Promise<string> {
    const reply = await handleMessage(userId, query, searchDeps);
    // In a mixed request the user wants an answer now, not "What is your budget?". If the search
    // agent stopped to ask for budget or type, show what matches so far. (A missing city still
    // has to be asked, since a search across every city isn't useful.)
    const s = readSession(d.store, userId);
    if (opts.mixed && s?.pending && s.pending !== "city" && s.city) {
      return handleMessage(userId, "just show me", searchDeps);
    }
    return reply;
  }

  // ---------- marketStatsAgent ----------
  async function marketStatsAgent(query: string): Promise<string> {
    return d.marketReport(query);
  }

  // ---------- recommendationAgent ----------
  // The handbook uses session.lastResults[0]. This also understands "the second one", "#7",
  // an MLS number or an address in the message.
  async function recommendationAgent(query: string, userId: string): Promise<string> {
    const topK = /\b(10|ten)\b/i.test(query) ? 10 : 5;
    const sameType = !/\b(any|other|all) (home )?(types?|kinds?)\b/i.test(query);

    const direct = findTarget(query);
    if (direct) return d.recommend(direct, { topK, sameType });

    const s = readSession(d.store, userId);
    const rows = s?.lastResults ?? [];
    if (!rows.length) {
      return "Which listing do you like? Send me its MLS number or address, or search first " +
        '(like "condos in Irvine under $1M") and then say "more like the first one".';
    }
    const ref = ordinalRef(query) ?? { kind: "page" as const, n: 1 };
    const start = ((s?.page ?? 1) - 1) * PAGE_SIZE; // card numbers on this page start at start + 1
    const i = ref.kind === "absolute" ? ref.n - start - 1 : ref.n === -1 ? rows.length - 1 : ref.n - 1;
    const row = rows[i];
    if (!row) {
      return `I only have results ${start + 1}–${start + rows.length} from your last search. ` +
        "Which one do you mean? You can also send me the MLS number.";
    }
    return d.recommend(`MLS# ${row.L_DisplayId ?? row.L_ListingID}`, { topK, sameType });
  }

  // ---------- ragAgent ----------
  async function ragAgent(query: string): Promise<string> {
    return d.rag(query);
  }

  // ---------- emailDraftAgent ----------
  // Works out what the email should cover, gets it from the other agents, and drafts it.
  async function emailDraftAgent(query: string, userId: string): Promise<string> {
    const sections: EmailSection[] = [];
    const wantsMarket = !!marketSignal(query) || /\b(market|stats|statistics|trends?|prices)\b/i.test(query);
    const pointsAtResults = /\b(these|them|those|this|that|it|results|listings|homes|houses|condos|properties)\b/i.test(query);

    if (wantsMarket) {
      const report = await d.marketReport(query);
      const parsed: Partial<PropertyFilters> = await d.parse(query).catch(() => ({}));
      sections.push({ kind: "market", title: parsed.city ?? "local", body: cleanForEmail(report) });
    }

    // Listings: a new search if the message describes one ("condos in Irvine"), otherwise the
    // last results.
    if (searchSignal(query)) await propertySearchAgent(query, userId, { mixed: true });
    const s = readSession(d.store, userId);
    if ((pointsAtResults || !wantsMarket) && s?.lastResults?.length) {
      const start = ((s.page ?? 1) - 1) * PAGE_SIZE;
      sections.push({
        kind: "listings",
        title: describeFilters(s),
        count: s.lastResults.length,
        body: s.lastResults.map((r, i) => formatListingCard(r, start + i + 1)).join("\n\n"),
      });
    }

    if (!sections.length) {
      return "What should the email cover? For example: " +
        '"email my client the Pasadena market stats", or search for homes first and then say "draft an email with these".';
    }
    // Listings first, then the market, the same order as a mixed reply.
    sections.sort((a, b) => (a.kind === "listings" ? -1 : 1) - (b.kind === "listings" ? -1 : 1));
    return buildEmail({ recipient: findRecipient(query), sections });
  }

  return {
    search: propertySearchAgent,
    market: marketStatsAgent,
    recommend: recommendationAgent,
    knowledge: ragAgent,
    email: emailDraftAgent,
  };
}

// Names used in the --route output, matching the handbook's agent registry.
export const AGENT_LABELS: Record<AgentName, string> = {
  search: "propertySearchAgent",
  market: "marketStatsAgent",
  recommend: "recommendationAgent",
  knowledge: "ragAgent",
  email: "emailDraftAgent",
};