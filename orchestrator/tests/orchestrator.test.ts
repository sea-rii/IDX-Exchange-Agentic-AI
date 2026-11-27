// Week 9 tests. The orchestrator runs with the real Week 4 conversation logic, but a fake
// parser, a fake listings table and fake market / recommendation / RAG agents, so these run
// without MySQL and without OpenAI.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PropertyFilters } from "../../nl-property-search/scripts/parser.ts";
import type { ListingRow } from "../../mls-search/scripts/format.ts";
import { createMemoryStore } from "../../conversational-search/scripts/session.ts";
import { classifyByRules, classifyIntent, knowledgePart, type AgentName, type SessionInfo } from "../scripts/intent.ts";
import { createAgents, sessionInfo, type AgentDeps, type AgentRegistry } from "../scripts/agents.ts";
import { orchestrate, HELP_REPLY } from "../scripts/orchestrate.ts";
import { buildEmail, findRecipient } from "../scripts/email.ts";

// ---------- fakes ----------

async function fakeParse(q: string): Promise<PropertyFilters> {
  const f: PropertyFilters = { city: null, minPrice: null, maxPrice: null, beds: null, baths: null,
    sqft: null, type: null, pool: null, hasView: null, maxHoa: null };
  const city = q.match(/\b(?:in|near) (?:the )?([A-Z][a-z]+(?: [A-Z][a-z]+)*)/) ?? q.match(/\bthe ([A-Z][a-z]+) market\b/);
  if (city) f.city = city[1];
  const price = q.match(/under \$?([\d.]+)\s*(m|k)\b/i);
  if (price) f.maxPrice = Number(price[1]) * (price[2].toLowerCase() === "m" ? 1_000_000 : 1_000);
  const beds = q.match(/(\d+)\+?\s*(?:bed|beds|bedroom|bedrooms)\b/i);
  if (beds) f.beds = Number(beds[1]);
  if (/\bcondos?\b/i.test(q)) f.type = "Condominium";
  else if (/\bsingle family\b|\bhouses?\b/i.test(q)) f.type = "SingleFamilyResidence";
  return f;
}

let id = 5000;
function row(city: string, type: string, price: number): ListingRow {
  id++;
  return {
    L_ListingID: id, L_DisplayId: String(1140000000 + id), L_Address: `${id} Colorado Blvd`, L_City: city,
    L_Zip: "91101", price: String(price), beds: 3, baths: "2.00", sqft: 1500, type, status: "Active",
    lat: null, lng: null, YearBuilt: 1990, AssociationFee: 0, DaysOnMarket: 10, PoolPrivateYN: "False",
    ViewYN: "False", FireplaceYN: "False", PhotoCount: 12,
    LA1_UserFirstName: null, LA1_UserLastName: null, LO1_OrganizationName: null,
  };
}

const TABLE: ListingRow[] = [
  ...[650_000, 700_000, 750_000, 800_000, 850_000, 900_000, 950_000].map((p) => row("Pasadena", "SingleFamilyResidence", p)),
  row("Pasadena", "Condominium", 550_000),
  row("Irvine", "Condominium", 700_000),
  row("Irvine", "SingleFamilyResidence", 1_100_000),
];

async function fakeSearch(f: Partial<PropertyFilters>, page = 1, limit = 5) {
  const rows = TABLE.filter((r) =>
    (!f.city || r.L_City === f.city) && (!f.type || r.type === f.type) &&
    (f.maxPrice == null || Number(r.price) <= f.maxPrice) && (f.beds == null || Number(r.beds) >= f.beds),
  ).sort((a, b) => Number(a.price) - Number(b.price));
  return { rows: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, totalPages: Math.ceil(rows.length / limit) };
}

const MARKET_REPORT = "Pasadena market\nMedian sale price: $1,250,000 (up 4.2% year over year)\nAsk me about another city.";

function setup(over: Partial<AgentDeps> = {}) {
  const calls: { agent: string; input: string }[] = [];
  const store = createMemoryStore();
  const d: AgentDeps = {
    store,
    parse: fakeParse,
    search: fakeSearch,
    marketReport: async (q) => { calls.push({ agent: "market", input: q }); return MARKET_REPORT; },
    recommend: async (t) => { calls.push({ agent: "recommend", input: t }); return `Because you liked: ${t}`; },
    rag: async (q) => { calls.push({ agent: "knowledge", input: q }); return `Answer to: ${q}\n\nSources:\n[1] primer.md`; },
    ...over,
  };
  const agents = createAgents(d);
  let llmCalls = 0;
  const say = async (text: string, user = "u1", chat?: (s: string, u: string) => Promise<string>) =>
    orchestrate(text, user, {
      agents,
      sessionInfo: (u) => sessionInfo(store, u),
      chat: chat ? async (s, u) => { llmCalls++; return chat(s, u); } : undefined,
    });
  return { say, calls, store, agents, llm: () => llmCalls };
}

const cards = (reply: string) => (reply.match(/^\d+\. /gm) ?? []).length;

// ---------- routing ----------

const NONE: SessionInfo = { activeSearch: false, waitingOnAnswer: false, hasResults: false };
const WAITING: SessionInfo = { activeSearch: true, waitingOnAnswer: true, hasResults: false };
const RESULTS: SessionInfo = { activeSearch: true, waitingOnAnswer: false, hasResults: true };

const ROUTES: [string, AgentName[], SessionInfo?][] = [
  // search
  ["Find homes in Irvine", ["search"]],
  ["3 bed condos in Tustin under $900k", ["search"]],
  ["Show me townhomes for sale in Long Beach", ["search"]],
  ["I want a house with a pool in Anaheim", ["search"]],
  ["Recommend some condos in Irvine", ["search"]], // no listing to start from, so this is a search
  // market
  ["Is now a good time to buy in San Diego?", ["market"]],
  ["How is the market in Pasadena?", ["market"]],
  ["What is the median price in Irvine?", ["market"]],
  ["What are condos in Irvine selling for?", ["market"]],
  ["What is the list-to-close ratio in Irvine?", ["market"]],
  ["Which cities are the hottest markets?", ["market"]],
  // knowledge
  ["What does DOM mean?", ["knowledge"]],
  ["What is a list-to-close ratio?", ["knowledge"]], // a definition, even though it names a metric
  ["What columns are in california_sold?", ["knowledge"]],
  ["What is L_SystemPrice?", ["knowledge"]],
  ["What is ClosePrice?", ["knowledge"]],
  ["Define escrow", ["knowledge"]],
  ["What is a cap rate?", ["knowledge"]],
  // recommend
  ["Show me homes like MLS# 1142070303", ["recommend"]],
  ["Anything similar to 177 Frame, Irvine?", ["recommend"]],
  ["More like the first one", ["recommend"], RESULTS],
  ["Find me something similar to #2", ["recommend"], RESULTS],
  // email
  ["Draft an email to Sarah about the Pasadena market", ["email"]],
  ["Email these to my client", ["email"], RESULTS],
  // mixed
  ["Find me affordable homes in Pasadena and tell me whether prices are rising.", ["search", "market"]],
  ["Show me 3 bed houses in Irvine and is it a good time to buy?", ["search", "market"]],
  ["Find condos in Irvine and what does HOA mean?", ["search", "knowledge"]],
  ["Homes like MLS# 1142070303, and how is the market there in Irvine?", ["recommend", "market"]],
  // follow-ups inside a Week 4 search
  ["Irvine", ["search"], WAITING],
  ["1.2M", ["search"], WAITING],
  ["a condo", ["search"], WAITING],
  ["any", ["search"], WAITING],
  ["more", ["search"], RESULTS],
  ["with a pool", ["search"], RESULTS],
  ["what about Tustin?", ["search"], RESULTS],
  ["start over", ["search"]],
  // nothing matches
  ["hello", []],
  ["What's the weather like?", []],
];

test("routing table: each message goes to the right agents", () => {
  const wrong: string[] = [];
  for (const [text, expected, s] of ROUTES) {
    const got = classifyByRules(text, s ?? NONE).agents;
    if (got.join("+") !== expected.join("+")) wrong.push(`"${text}" -> ${got.join("+") || "none"}, expected ${expected.join("+") || "none"}`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(ROUTES.length >= 35);
});

test("intent names match the handbook (search, market, recommend, knowledge, mixed)", () => {
  assert.equal(classifyByRules("Find homes in Irvine").intent, "search");
  assert.equal(classifyByRules("How is the market in Pasadena?").intent, "market");
  assert.equal(classifyByRules("Homes like MLS# 1142070303").intent, "recommend");
  assert.equal(classifyByRules("What does DOM mean?").intent, "knowledge");
  assert.equal(classifyByRules("Find homes in Pasadena and are prices rising?").intent, "mixed");
  assert.equal(classifyByRules("Email my client the Irvine market stats").intent, "email");
  assert.equal(classifyByRules("hello").intent, "unknown");
});

test("short replies only go to search when a search is in progress", () => {
  assert.deepEqual(classifyByRules("Irvine", NONE).agents, []);
  assert.deepEqual(classifyByRules("Irvine", WAITING).agents, ["search"]);
  assert.deepEqual(classifyByRules("more", NONE).agents, []);
});

test("the model is only asked when no rule matches", async () => {
  const { say, llm } = setup();
  await say("What does DOM mean?", "u1", async () => "search");
  assert.equal(llm(), 0);
  const r = await say("Are there any nice spots near the beach in Laguna Beach?", "u1", async () => "search");
  assert.equal(llm(), 1);
  assert.equal(r.route.intent, "search");
  assert.match(r.route.reason, /model/);
});

test("model output that isn't a label falls back to the help reply", async () => {
  const route = await classifyIntent("hello", NONE, async () => "none");
  assert.equal(route.intent, "unknown");
  const broken = await classifyIntent("hello", NONE, async () => { throw new Error("no key"); });
  assert.equal(broken.intent, "unknown");
});

test("unknown messages get the help reply and run no agent", async () => {
  const { say, calls } = setup();
  const r = await say("hello");
  assert.equal(r.reply, HELP_REPLY);
  assert.equal(calls.length, 0);
});

// ---------- the handbook example ----------

test("handbook example: search and market run together and are merged into one reply", async () => {
  const { say, calls } = setup();
  const r = await say("Find me affordable homes in Pasadena and tell me whether prices are rising.");
  assert.equal(r.route.intent, "mixed");
  assert.deepEqual(r.route.agents, ["search", "market"]);
  // Listings first, then the market report, in one reply.
  assert.match(r.reply, /^LISTINGS\n\nHomes in Pasadena\n8 matches · page 1 of 2/);
  assert.equal(cards(r.reply), 5);
  assert.ok(r.reply.indexOf("LISTINGS") < r.reply.indexOf("MARKET"));
  assert.match(r.reply, /MARKET\n\nPasadena market\nMedian sale price: \$1,250,000/);
  assert.deepEqual(calls.map((c) => c.agent), ["market"]);
  // No follow-up question in a mixed reply: it showed results instead of asking for a budget.
  assert.doesNotMatch(r.reply, /What is your budget\?/);
});

test("mixed agents run in parallel, not one after the other", async () => {
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const slow = async (label: string) => { started++; if (started === 2) release(); await gate; return label; };
  const agents = { search: () => slow("L"), market: () => slow("M") } as unknown as AgentRegistry;
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("agents ran one after the other")), 500));
  const r = await Promise.race([
    orchestrate("Find homes in Pasadena and are prices rising?", "u1", { agents, sessionInfo: () => NONE }),
    timeout,
  ]) as { reply: string };
  assert.equal(started, 2);
  assert.match(r.reply, /LISTINGS\n\nL[\s\S]*MARKET\n\nM/);
});

test("if one agent fails in a mixed request, the other still answers", async () => {
  const { say } = setup({ marketReport: async () => { throw new Error("MySQL down"); } });
  const r = await say("Find homes in Pasadena and tell me whether prices are rising");
  assert.match(r.reply, /LISTINGS\n\nHomes in Pasadena/);
  assert.match(r.reply, /MARKET\n\nMarket stats aren't available right now\./);
});

test("mixed search + knowledge: the RAG agent only gets the definition part", async () => {
  const { say, calls } = setup();
  const r = await say("Find condos in Irvine and what does HOA mean?");
  assert.deepEqual(calls, [{ agent: "knowledge", input: "what does HOA mean?" }]);
  assert.match(r.reply, /LISTINGS\n\nCondos in Irvine\n1 match/);
  assert.match(r.reply, /DEFINITIONS\n\nAnswer to: what does HOA mean\?/);
  assert.equal(knowledgePart("Show me houses in Tustin, also define escrow"), "define escrow?");
});

test("a mixed request with no city still asks for the city", async () => {
  const { say } = setup();
  const r = await say("Find me a condo and is it a good time to buy?");
  assert.match(r.reply, /LISTINGS\n\nGot it: Condos\. Which city are you looking in\?/);
});

// ---------- single agents ----------

test("a search conversation keeps working through the orchestrator", async () => {
  const { say } = setup();
  assert.match((await say("Find homes in Pasadena")).reply, /What is your budget\?/);
  assert.match((await say("under 900k")).reply, /condo, townhome, or single family\?/);
  const r = await say("a house");
  assert.equal(r.route.intent, "search");
  assert.match(r.reply, /Single family homes in Pasadena · up to \$900K\n6 matches/);
  assert.match((await say("more")).reply, /page 2 of 2/);
});

test("single-agent replies come back exactly as the agent wrote them", async () => {
  const { say } = setup();
  assert.equal((await say("How is the market in Pasadena?")).reply, MARKET_REPORT);
  assert.equal((await say("What does DOM mean?")).reply, "Answer to: What does DOM mean?\n\nSources:\n[1] primer.md");
});

// ---------- recommendations from the session ----------

test("recommend uses the listing the user points at in the last results", async () => {
  const { say, calls } = setup();
  await say("Show me houses in Pasadena under 1M");
  await say("More like the second one");
  await say("homes like the last one");
  await say("something similar to this one");
  assert.deepEqual(calls.map((c) => c.input), ["MLS# 1140005002", "MLS# 1140005005", "MLS# 1140005001"]);
});

test('"#7" after "more" picks the 7th card, not the 7th row of the page', async () => {
  const { say, calls } = setup();
  await say("Show me houses in Pasadena under 1M");
  await say("more");
  await say("homes similar to #7");
  assert.deepEqual(calls.map((c) => c.input), ["MLS# 1140005007"]);
  const r = await say("homes similar to #3");
  assert.match(r.reply, /I only have results 6–7/);
});

test("recommend with an MLS number or address doesn't need a search first", async () => {
  const { say, calls } = setup();
  await say("Show me homes like MLS# 1142070303");
  await say("Anything similar to 177 Frame, Irvine?");
  assert.deepEqual(calls.map((c) => c.input), ["MLS# 1142070303", "177 Frame, Irvine"]);
});

test("recommend with nothing to start from asks for a listing", async () => {
  const { say, calls } = setup();
  const r = await say("show me more like the first one");
  assert.equal(r.route.intent, "recommend");
  assert.match(r.reply, /Which listing do you like\?/);
  assert.equal(calls.length, 0);
});

// ---------- email ----------

test("email: market update for a named client", async () => {
  const { say, calls } = setup();
  const r = await say("Draft an email to Sarah about the Pasadena market");
  assert.equal(r.route.intent, "email");
  assert.deepEqual(calls.map((c) => c.agent), ["market"]);
  assert.match(r.reply, /^Here is a draft\. Nothing has been sent\.\n\nSubject: Market update: Pasadena\n\nHi Sarah,/);
  assert.match(r.reply, /Median sale price: \$1,250,000/);
  assert.doesNotMatch(r.reply, /Ask me about another city/); // chat tips are left out of emails
  assert.match(r.reply, /Best,\n\[Your name\]$/);
});

test("email: the listings from the last search", async () => {
  const { say } = setup();
  await say("Show me houses in Pasadena under 1M");
  const r = await say("Email these to my client Priya");
  assert.match(r.reply, /Subject: 5 homes for you: Single family homes in Pasadena · up to \$1M/);
  assert.match(r.reply, /Hi Priya,/);
  assert.match(r.reply, /Here are 5 active listings that match what you're looking for/);
  assert.equal(cards(r.reply), 5);
});

test("email: a new search plus market stats in one email", async () => {
  const { say } = setup();
  const r = await say("Write an email with condos in Irvine and the market trends");
  assert.match(r.reply, /Subject: Listings and market update: Irvine/);
  assert.ok(r.reply.indexOf("active listing") < r.reply.indexOf("market, based on"));
});

test("email with nothing to put in it asks what to cover", async () => {
  const { say } = setup();
  assert.match((await say("draft an email")).reply, /What should the email cover\?/);
});

test("email helpers", () => {
  assert.equal(findRecipient("Draft an email to Sarah about the market"), "Sarah");
  assert.equal(findRecipient("email my client Priya these homes"), "Priya");
  assert.equal(findRecipient("send this to my client"), null);
  assert.equal(findRecipient("email to Pasadena buyers"), null);
  const one = buildEmail({ recipient: null, sections: [{ kind: "listings", title: "Condos in Irvine", body: "1. A", count: 1 }] });
  assert.match(one, /Subject: 1 home for you: Condos in Irvine\n\nHi,\n\nHere is 1 active listing/);
});