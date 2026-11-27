// Intent classifier for the orchestrator (handbook Week 9).
//
// classifyIntent() decides which agent (or agents) should answer a message:
//
//   "search"    -> propertySearchAgent   (Week 4 conversational search on rets_property)
//   "market"    -> marketStatsAgent      (Week 5 market stats on california_sold)
//   "recommend" -> recommendationAgent   (Week 7 similar listings with comp checks)
//   "knowledge" -> ragAgent              (Week 8 RAG over the source documents)
//   "email"     -> emailDraftAgent       (new this week: client email drafts)
//   "mixed"     -> two or more of the above, run in parallel
//
// The rules below are free and give the same answer every time. Only a message that no rule
// matches is sent to the model (gpt-4o-mini), and only if a chat function is passed in.
import { isMore, isReset, isShowNow, isSkip, parseMoney, parseType, parseCityAnswer, findRemovals }
  from "../../conversational-search/scripts/answers.ts";

export type AgentName = "search" | "market" | "recommend" | "knowledge" | "email";
export type Intent = AgentName | "mixed" | "unknown";

export interface Route {
  intent: Intent;
  agents: AgentName[]; // in the order the sections are shown
  reason: string; // why, for --route and the tests
}

export interface SessionInfo {
  activeSearch: boolean; // the user is in the middle of a search (Week 4 session not expired)
  waitingOnAnswer: boolean; // the search agent just asked a question (city, budget or type)
  hasResults: boolean; // the last search showed listings
}

export const NO_SESSION: SessionInfo = { activeSearch: false, waitingOnAnswer: false, hasResults: false };

const ORDER: AgentName[] = ["search", "recommend", "market", "knowledge"];

const HOME_WORDS = String.raw`(homes?|houses?|condos?|condominiums?|townhomes?|townhouses?|properties|property|listings?|places?|land|lots?|real estate|single[- ]family)`;

// Real estate words that are worth a definition lookup in "What is ___?".
const RE_TERMS = /\b(escrow|hoa|dom|cdom|comps?|comparables?|cap rate|contingenc\w*|appraisal|mls|idx|reso|trestle|apn|ltv|earnest money|closing costs?|pmi|title|ratio|days on market|list price|close price|sale price|price per sq\w*|absorption|months of supply|inventory|pending|active under contract|short sale|reo|foreclosure|cash flow|noi|gross rent multiplier|arv|amortization|points|pre-?approval|pre-?qualification|dti|fha|va loan|jumbo|refinanc\w*|equity|lien|deed|easement|zoning|setback|hoa fees?|mello-roos|property tax)\b/;

// ---------- signals ----------

// "What does DOM mean?", "define escrow", "what is a cap rate", "What is ClosePrice?"
export function knowledgeSignal(text: string): string | null {
  const t = text.toLowerCase();
  if (/\bwhat(?:'s| is| are)? (?:does|do) [\w\s/'"&.-]{1,50}? (?:mean|stand for)\b/.test(t)) return "asks what a term means";
  if (/\b(define|definition of|meaning of|stand for|explain what|explain the term|what'?s the difference between)\b/.test(t)) return "asks for a definition";
  if (/\b(columns?|fields?|schema)\b/.test(t) && /\b(rets_property|california_sold|table|tables|mls|trestle|reso)\b/.test(t)) return "asks about tables or fields";
  if (/\brets_property\b|\bcalifornia_sold\b/.test(t)) return "names a table";
  if (/\bL_[A-Za-z0-9_]+|\bLM_[A-Za-z0-9_]+/.test(text)) return "names an MLS field";
  if (/\bhow (?:is|are|do you|does one) [\w\s'-]{1,40}? (?:calculated|computed|measured|worked out)\b/.test(t)) return "asks how a metric is calculated";
  // "What is a cap rate?" / "What is DOM?" / "What is ClosePrice?" / "What is escrow?"
  // Short, not about a place, and the thing asked about looks like a term.
  const m = text.match(/^\s*what(?:'s| is| are)\s+(an?\s+|the\s+)?([^?]{1,40}?)\??\s*$/i);
  if (m && !/\b(in|near|around|for)\s+\S/i.test(m[2]) && !/\d{5}/.test(m[2])) {
    const term = m[2];
    const looksLikeTerm =
      !!m[1]?.trim().match(/^an?$/i) && !new RegExp(`^${HOME_WORDS}$`, "i").test(term) || // "a cap rate"
      /\b[A-Z]{2,6}\b/.test(term) || // DOM, HOA, CDOM
      /\b[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+\b/.test(term) || // ClosePrice
      RE_TERMS.test(term.toLowerCase());
    if (looksLikeTerm) return "asks what something is";
  }
  if (/\b[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+\b/.test(text) && /\b(what|mean|means|meaning|field)\b/i.test(text)) return "names a field";
  return null;
}

export function marketSignal(text: string): string | null {
  const t = text.toLowerCase();
  const rules: [RegExp, string][] = [
    [/\b(housing |real estate |the )?market\b/, "mentions the market"],
    [/\b(trend|trends|trending)\b/, "asks about trends"],
    [/\b(rising|falling|going up|going down|dropping|climbing|increasing|decreasing|cooling|heating up|appreciat\w*|depreciat\w*)\b/, "asks if prices are moving"],
    [/\b(median|average|avg|typical) (sale |sold |home |house |condo |close |closing |list |listing )?(price|prices|value|values)\b/, "asks for a median or average"],
    [/\bprice per (sq|square)|\bper sq ?ft|\$\/sq ?ft|\bppsf\b/, "asks for price per sqft"],
    [/\b(days on market|list[- ]to[- ](close|sale)|months of supply|inventory|absorption)\b/, "asks for a market metric"],
    [/\bgood time to (buy|sell)\b|\bshould i (buy|sell|wait)\b|\b(buyer'?s|seller'?s) market\b/, "asks about timing"],
    [/\b(sold for|selling for|going for|sell for)\b|\b(sales|sold) (in|last|this|over)\b/, "asks what homes sell for"],
    [/\b(top|hottest|busiest|most expensive|cheapest) (cities|city|markets?|zip ?codes?|areas?)\b/, "asks for top cities"],
    [/\b(year over year|month over month|yoy|mom)\b/, "asks for a change over time"],
    [/\bhow (is|are) (home |house |condo )?(prices|values|sales)\b|\bhome values\b|\bprices? (are|have been|has been)\b/, "asks about prices"],
  ];
  for (const [re, why] of rules) if (re.test(t)) return why;
  return null;
}

// Strong signs that the user wants listings: an action word plus a home word, "for sale", beds,
// or a budget. "Condos in Irvine" alone is a weak sign (it is also how people ask about a market).
export function searchSignal(text: string): { strong: boolean; why: string } | null {
  const t = text.toLowerCase();
  if (new RegExp(`\\b(find|search|show|list|looking for|look for|want|need|buy|get)\\b.{0,60}\\b${HOME_WORDS}\\b`).test(t))
    return { strong: true, why: "asks to find homes" };
  if (/\bfor sale\b|\bon the market\b|\bavailable\b/.test(t) && new RegExp(`\\b${HOME_WORDS}\\b`).test(t))
    return { strong: true, why: "asks for homes for sale" };
  if (/\b\d+\s*\+?\s*-?(bed|beds|bd|br|bedroom|bedrooms|bath|baths|ba|bathroom|bathrooms)\b/.test(t))
    return { strong: true, why: "gives a number of beds or baths" };
  if (/\b(under|below|less than|up to|max|no more than|budget( of| is)?)\s*\$?\d/.test(t))
    return { strong: true, why: "gives a budget" };
  if (/\bwith (a )?(pool|view|yard|garage|fireplace)\b/.test(t)) return { strong: true, why: "asks for a feature" };
  if (new RegExp(`\\b${HOME_WORDS}\\s+(in|near|around)\\s+[a-z]`).test(t)) return { strong: false, why: "names homes in a place" };
  return null;
}

// "the first one", "#3", "number 2", "this one", "it"
export function ordinalRef(text: string): { kind: "page" | "absolute"; n: number } | null {
  const t = text.toLowerCase();
  const words: Record<string, number> = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, fifth: 5, "5th": 5, top: 1 };
  const w = t.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|top|last)\s+(one|listing|home|house|condo|townhome|result|property|place|pick)\b/);
  if (w) return w[1] === "last" ? { kind: "page", n: -1 } : { kind: "page", n: words[w[1]] };
  const n = t.match(/(?:#|\bnumber\s+|\bno\.\s*)(\d{1,2})\b/);
  if (n) return { kind: "absolute", n: Number(n[1]) };
  if (/\b(this|that) (one|listing|home|house|condo|place|property)\b|\b(like|similar to) (it|this|that)\b/.test(t)) return { kind: "page", n: 1 };
  return null;
}

// An MLS number or a street address the user gave in the message.
export function findTarget(text: string): string | null {
  const mls = text.match(/\bMLS\s*(?:#|no\.?|number)?\s*:?\s*([A-Z0-9-]{4,})\b/i);
  if (mls) return `MLS# ${mls[1]}`;
  const bare = text.match(/\b(?:[A-Z]{2,5}-?)?\d{7,}\b/);
  if (bare) return `MLS# ${bare[0]}`;
  const addr = text.match(/\b(?:like|to|as|at)\s+(\d{1,6}\s+[A-Za-z][A-Za-z0-9 .'-]*?(?:,\s*[A-Za-z][A-Za-z .'-]*)?)\s*(?:[?.!]|$)/);
  if (addr) return addr[1].trim();
  return null;
}

export function recommendSignal(text: string): string | null {
  const t = text.toLowerCase();
  if (/\b(similar|comparable) (to|homes|houses|condos|listings|properties|ones)\b|\bsimilar\b/.test(t)) return "asks for similar listings";
  if (new RegExp(`\\b(more|other|anything|something|${HOME_WORDS}|ones) like\\b`).test(t)) return "asks for listings like one";
  if (/\b(recommend|recommendations?|suggest|alternatives? to)\b/.test(t)) return "asks for recommendations";
  return null;
}

export function emailSignal(text: string): string | null {
  const t = text.toLowerCase();
  if (/\b(e-?mail|draft|compose)\b/.test(t)) return "asks for an email";
  if (/\bwrite (up |me )?(a |an )?(note|message|summary|letter)\b/.test(t)) return "asks for a written summary";
  if (/\b(send|share) (this|these|it|them|that) (to|with)\b/.test(t)) return "asks to send results";
  return null;
}

// A short reply that only makes sense inside a Week 4 search ("Irvine", "1.2M", "more", "any").
export function searchFollowUp(text: string, s: SessionInfo): string | null {
  const t = text.trim();
  if (isReset(t)) return "starts a new search";
  if (!s.activeSearch) return null;
  if (isMore(t)) return "asks for more results";
  if (isShowNow(t)) return "asks to see results now";
  if (findRemovals(t).length) return "removes a filter";
  if (/^(what|how) about\s+/i.test(t) && t.split(/\s+/).length <= 6) return "switches the search";
  if (/^(only|just|actually|make it|change|instead)\b/i.test(t)) return "changes a filter";
  if (s.waitingOnAnswer && t.split(/\s+/).length <= 6) {
    if (isSkip(t) || parseMoney(t) || parseType(t) || parseCityAnswer(t)) return "answers the search question";
  }
  if (t.split(/\s+/).length <= 4 && (parseMoney(t) || parseType(t))) return "changes a filter";
  return null;
}

// ---------- classifier ----------

export function classifyByRules(text: string, s: SessionInfo = NO_SESSION): Route {
  const email = emailSignal(text);
  if (email) return { intent: "email", agents: ["email"], reason: email };

  const followUp = searchFollowUp(text, s);
  const know = knowledgeSignal(text);
  const market = marketSignal(text);
  const search = searchSignal(text);
  const rec = recommendSignal(text);
  const target = findTarget(text) ?? (ordinalRef(text) && s.hasResults ? "a listing from the last results" : null);

  const picked = new Set<AgentName>();
  const why: string[] = [];
  const add = (a: AgentName, reason: string) => { picked.add(a); why.push(`${a}: ${reason}`); };

  // Recommend needs a listing to start from. "Recommend some condos in Irvine" is a search.
  if (rec && (target || s.hasResults)) add("recommend", `${rec} (${target ?? "the last results"})`);
  else if (rec && !search && !market && !know) add("recommend", `${rec} (no listing given yet)`);

  if (know) add("knowledge", know);

  // A definition question that happens to name a metric ("What is a list-to-close ratio?")
  // is knowledge, not market. With a place in it ("...in Irvine?"), it is market.
  const namesPlace = /\b(in|near|around|for)\s+[A-Z][a-z]/.test(text) || /\b\d{5}\b/.test(text) || !!search;
  if (market && (!know || namesPlace)) add("market", market);

  if (!picked.has("recommend")) {
    if (search?.strong) add("search", search.why);
    else if (search && !market) add("search", search.why);
    else if (followUp && !picked.size) add("search", followUp);
  }

  const agents = ORDER.filter((a) => picked.has(a));
  if (!agents.length) return { intent: "unknown", agents: [], reason: "no rule matched" };
  return { intent: agents.length > 1 ? "mixed" : agents[0], agents, reason: why.join("; ") };
}

export type ChatFn = (system: string, user: string) => Promise<string>;

const LLM_SYSTEM = `You route messages for a real estate assistant. Pick every label that applies:
search: find homes or listings for sale
market: market statistics, prices, trends, whether it is a good time to buy or sell
recommend: listings similar to a specific listing
knowledge: what a real estate term, MLS field or table means
email: write an email or summary for a client
none: anything else
Reply with the labels only, comma separated, like "search, market".`;

// Rules first. The model is only asked when no rule matched.
export async function classifyIntent(text: string, s: SessionInfo = NO_SESSION, chat?: ChatFn): Promise<Route> {
  const byRules = classifyByRules(text, s);
  if (byRules.intent !== "unknown" || !chat) return byRules;
  let raw = "";
  try { raw = (await chat(LLM_SYSTEM, text)).toLowerCase(); } catch { return byRules; }
  const found = new Set((raw.match(/\b(search|market|recommend|knowledge|email)\b/g) ?? []) as AgentName[]);
  if (found.has("email")) return { intent: "email", agents: ["email"], reason: "model: email" };
  const agents = ORDER.filter((a) => found.has(a));
  if (!agents.length) return { intent: "unknown", agents: [], reason: "no rule matched; model said none" };
  return { intent: agents.length > 1 ? "mixed" : agents[0], agents, reason: `model: ${agents.join(", ")}` };
}

// For a mixed message, the RAG agent gets only the part that asks for a definition, so
// "Find condos in Irvine and what does HOA mean?" retrieves on "what does HOA mean?".
export function knowledgePart(text: string): string {
  const parts = text.split(/(?:[.;!?]\s+|,\s*|\s+(?:and also|and|also|plus|then)\s+)/i).map((p) => p.trim()).filter(Boolean);
  const hit = parts.find((p) => knowledgeSignal(p));
  if (!hit) return text;
  const q = hit.replace(/^(and also|and|also|plus|then)\s+/i, "").replace(/^(tell me|can you tell me|please)\s+/i, "");
  return /[?]$/.test(q) ? q : q + "?";
}