// Week 10 tests. A fake orchestrator stands in for Week 9, so these run without MySQL,
// OpenAI or WhatsApp.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ListingRow } from "../../mls-search/scripts/format.ts";
import { formatForWhatsApp, formatListingCard, toWhatsAppText } from "../scripts/format.ts";
import { onWhatsAppMessage, normalizeUser, EMPTY_REPLY, ERROR_REPLY, DB_DOWN_REPLY, type WhatsAppDeps } from "../scripts/handler.ts";

function row(id: number, over: Partial<ListingRow> = {}): ListingRow {
  return {
    L_ListingID: id, L_DisplayId: String(1140000000 + id), L_Address: `${id} Colorado Blvd`, L_City: "Pasadena",
    L_Zip: "91101", price: "650000", beds: 3, baths: "2.00", sqft: 1500, type: "SingleFamilyResidence", status: "Active",
    lat: null, lng: null, YearBuilt: 1990, AssociationFee: 0, DaysOnMarket: 10, PoolPrivateYN: "False",
    ViewYN: "False", FireplaceYN: "False", PhotoCount: 12,
    LA1_UserFirstName: null, LA1_UserLastName: null, LO1_OrganizationName: null,
    ...over,
  };
}

// Exactly what the Week 4 formatChatCard() prints.
const card = (n: number, r: ListingRow) =>
  `${n}. ${r.L_Address}, ${r.L_City} ${r.L_Zip}\n$${Number(r.price).toLocaleString("en-US")} · ${r.beds} bd · ${Number(r.baths)} ba · ${r.PhotoCount} photos\nMLS# ${r.L_DisplayId}`;

const SEARCH_REPLY = (rows: ListingRow[]) =>
  ["Homes in Pasadena\n2 matches · page 1 of 1 · lowest price first", ...rows.map((r, i) => card(i + 1, r)),
    'Change a filter (like "under $1M" or "with a pool") or say "start over".'].join("\n\n");

// ---------- listing cards ----------

test("listing card uses the saved row for sqft and days on market", () => {
  const r = row(5001);
  const out = formatListingCard(card(1, r), [r]);
  assert.equal(out,
    "**1. 🏠 5001 Colorado Blvd, Pasadena 91101**\n" +
    "💰 $650,000 | 🛏️ 3bd/2ba | 📐 1,500 sqft\n" +
    "📅 10 days on market · 📷 12 photos\n" +
    "🔖 MLS# 1140005001");
});

test("listing card still formats when the saved row is missing", () => {
  const out = formatListingCard(card(2, row(5002)), []);
  assert.equal(out,
    "**2. 🏠 5002 Colorado Blvd, Pasadena 91101**\n" +
    "💰 $650,000 | 🛏️ 3bd/2ba\n" +
    "📷 12 photos\n" +
    "🔖 MLS# 1140005002");
});

test("listing card matches by listing id when there is no display id", () => {
  const r = row(5003, { L_DisplayId: null, sqft: 2100, DaysOnMarket: 1 });
  const block = `1. 5003 Colorado Blvd, Pasadena 91101\n$650,000 · 3 bd · 2 ba · 12 photos\nMLS# 5003`;
  const out = formatListingCard(block, [r])!;
  assert.match(out, /📐 2,100 sqft/);
  assert.match(out, /📅 1 day on market/);
});

test("missing sqft and days on market are left out, not shown as null", () => {
  const r = row(5004, { sqft: null, DaysOnMarket: null });
  const out = formatListingCard(card(1, r), [r])!;
  assert.doesNotMatch(out, /null|NaN|undefined|sqft|on market/);
  assert.match(out, /📷 12 photos/);
});

test("a numbered list that isn't a listing card is left alone", () => {
  assert.equal(formatListingCard("1. Median price\nup 4% this year\nMLS# none", []), null);
});

test("0 bedrooms shows as Studio", () => {
  const r = row(5005, { beds: 0, baths: "1.00" });
  assert.match(formatListingCard(card(1, r), [r])!, /🛏️ Studio\/1ba/);
});

// ---------- whole replies ----------

test("search reply keeps header and footer and formats every card", () => {
  const rows = [row(5001), row(5002, { price: "700000" })];
  const out = formatForWhatsApp(SEARCH_REPLY(rows), rows);
  assert.match(out, /^Homes in Pasadena\n2 matches/);
  assert.equal((out.match(/🏠/g) ?? []).length, 2);
  assert.match(out, /💰 \$700,000/);
  assert.match(out, /say "start over"\.$/);
});

test("mixed reply: section titles become bold, divider stays", () => {
  const rows = [row(5001)];
  const mixed = `LISTINGS\n\n${card(1, rows[0])}\n\n${"─".repeat(24)}\n\nMARKET\n\nPasadena market\nMedian sale price: $1,250,000`;
  const out = formatForWhatsApp(mixed, rows);
  assert.match(out, /^\*\*LISTINGS\*\*/);
  assert.match(out, /\n\*\*MARKET\*\*\n/);
  assert.match(out, /─{24}/);
  assert.match(out, /Median sale price: \$1,250,000/);
});

test("bold stays Markdown **bold** (OpenClaw converts it); headings and links are simplified", () => {
  assert.equal(toWhatsAppText("**DOM** means days on market"), "**DOM** means days on market");
  assert.equal(toWhatsAppText("## Sources"), "**Sources**");
  assert.equal(toWhatsAppText("See [RESO](https://dd.reso.org/DD2.0/)"), "See RESO: https://dd.reso.org/DD2.0/");
  assert.equal(toWhatsAppText("MLS# 1140005001"), "MLS# 1140005001");
  assert.equal(toWhatsAppText("Which city are you looking in?"), "Which city are you looking in?");
});

test("empty reply becomes the handbook's 'No results found.'", () => {
  assert.equal(formatForWhatsApp("   "), "No results found.");
});

// ---------- handler ----------

function fakeDeps(over: Partial<WhatsAppDeps> = {}) {
  const calls: { text: string; userId: string }[] = [];
  const logged: unknown[] = [];
  const rows = [row(5001)];
  const deps: WhatsAppDeps = {
    async orchestrate(text, userId) { calls.push({ text, userId }); return { reply: SEARCH_REPLY(rows) }; },
    lastResults: () => rows,
    log: (_m, e) => { logged.push(e); },
    ...over,
  };
  return { deps, calls, logged };
}

test("handler sends the trimmed message and user id to the orchestrator", async () => {
  const { deps, calls } = fakeDeps();
  const out = await onWhatsAppMessage("  3 bed homes in Pasadena  ", "whatsapp:+15551234567", deps);
  assert.deepEqual(calls, [{ text: "3 bed homes in Pasadena", userId: "whatsapp:+15551234567" }]);
  assert.match(out, /🏠/);
});

test("empty message (photo or voice note) gets the help text, no orchestrator call", async () => {
  const { deps, calls } = fakeDeps();
  assert.equal(await onWhatsAppMessage("  ", "u1", deps), EMPTY_REPLY);
  assert.equal(calls.length, 0);
});

test("orchestrator error: friendly reply, error is logged", async () => {
  const boom = new Error("something broke");
  const { deps, logged } = fakeDeps({ orchestrate: async () => { throw boom; } });
  assert.equal(await onWhatsAppMessage("homes in Irvine", "u1", deps), ERROR_REPLY);
  assert.deepEqual(logged, [boom]);
});

test("MySQL down: tells the user the database is offline", async () => {
  const err = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  const { deps } = fakeDeps({ orchestrate: async () => { throw err; } });
  assert.equal(await onWhatsAppMessage("homes in Irvine", "u1", deps), DB_DOWN_REPLY);
});

test("session lookup failing doesn't break the reply", async () => {
  const { deps } = fakeDeps({ lastResults: () => { throw new Error("bad session file"); } });
  const out = await onWhatsAppMessage("homes in Pasadena", "u1", deps);
  assert.match(out, /🏠 5001 Colorado Blvd/);
  assert.doesNotMatch(out, /📐/); // no saved row, so no sqft
});

// ---------- user ids ----------

test("phone numbers in any format map to the same user", () => {
  assert.equal(normalizeUser("+1 (555) 123-4567"), "whatsapp:+15551234567");
  assert.equal(normalizeUser("15551234567"), "whatsapp:+15551234567");
  assert.equal(normalizeUser("dashboard"), "dashboard");
  assert.equal(normalizeUser("  "), "whatsapp-local");
});