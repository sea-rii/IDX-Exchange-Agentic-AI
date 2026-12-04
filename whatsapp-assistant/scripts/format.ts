// WhatsApp formatting (handbook Week 10).
//
// formatForWhatsApp() takes the orchestrator's plain-text reply and makes it read well in
// WhatsApp:
//
//   - Listing cards from the search agent become emoji cards, like the handbook:
//       **1. 🏠 1234 Colorado Blvd, Pasadena 91101**
//       💰 $650,000 | 🛏️ 3bd/2ba | 📐 1,500 sqft
//       📅 10 days on market · 📷 12 photos
//       🔖 MLS# 1140005001
//     The card text only has price, beds, baths and photos, so sqft and days on market come
//     from the user's saved search results (session.lastResults), matched by MLS number.
//   - Section titles from mixed replies ("LISTINGS", "MARKET") become bold.
//   - Headings and links are changed to forms WhatsApp can show:
//       # Heading -> **Heading**, [text](url) -> text: url
//
// Bold is written as Markdown **bold**. OpenClaw converts the reply from Markdown to WhatsApp
// style before sending, so **bold** arrives as WhatsApp bold. (A single *x* would be read as
// Markdown italics and show up in italics.)
//
// Anything else is left exactly as the agents wrote it.
import type { ListingRow } from "../../mls-search/scripts/format.ts";

// Week 4 formatChatCard():  "1. <address>\n<$price · 3 bd · 2 ba · 12 photos>\nMLS# <id>"
const CARD = /^(\d+)\. (.+)\n(.+)\nMLS# (\S+)$/;

const num = (v: unknown) =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

interface CardFields {
  n: string;
  address: string;
  mls: string;
  price: number | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  dom: number | null;
  photos: number | null;
}

function buildCard(c: CardFields): string {
  const facts = [
    c.price !== null && `💰 ${money(c.price)}`,
    (c.beds !== null || c.baths !== null) &&
      (c.beds === 0 ? `🛏️ Studio/${c.baths ?? "?"}ba` : `🛏️ ${c.beds ?? "?"}bd/${c.baths ?? "?"}ba`),
    c.sqft !== null && c.sqft > 0 && `📐 ${Math.round(c.sqft).toLocaleString("en-US")} sqft`,
  ].filter(Boolean).join(" | ");
  const extra = [
    c.dom !== null && `📅 ${c.dom} day${c.dom === 1 ? "" : "s"} on market`,
    c.photos !== null && `📷 ${c.photos} photo${c.photos === 1 ? "" : "s"}`,
  ].filter(Boolean).join(" · ");
  return [`**${c.n}. 🏠 ${c.address}**`, facts, extra, `🔖 MLS# ${c.mls}`].filter(Boolean).join("\n");
}

// Reads "$650,000 · 3 bd · 2 ba · 12 photos" back into numbers (used when no saved row matches).
function parseDetails(line: string) {
  const price = line.match(/\$([\d,]+)/);
  const beds = line.match(/([\d.]+) bd\b/);
  const baths = line.match(/([\d.]+) ba\b/);
  const photos = line.match(/(\d+) photos?\b/);
  return {
    price: price ? Number(price[1].replace(/,/g, "")) : null,
    beds: beds ? Number(beds[1]) : null,
    baths: baths ? Number(baths[1]) : null,
    photos: photos ? Number(photos[1]) : null,
  };
}

export function formatListingCard(block: string, rows: ListingRow[] = []): string | null {
  const m = block.match(CARD);
  if (!m) return null;
  const [, n, address, details, mls] = m;
  const row = rows.find((r) => String(r.L_DisplayId ?? "") === mls || String(r.L_ListingID) === mls);
  const parsed = parseDetails(details);
  // Only use the card if it really is a listing card (it has a price or beds/baths).
  if (!row && parsed.price === null && parsed.beds === null && parsed.baths === null) return null;
  return buildCard({
    n,
    address,
    mls,
    price: row ? num(row.price) : parsed.price,
    beds: row ? num(row.beds) : parsed.beds,
    baths: row ? num(row.baths) : parsed.baths,
    sqft: row ? num(row.sqft) : null,
    dom: row ? num(row.DaysOnMarket) : null,
    photos: row ? num(row.PhotoCount) : parsed.photos,
  });
}

// A short line in capitals with no digits, like "LISTINGS" or "MARKET STATS".
const isSectionTitle = (line: string) => {
  const t = line.trim();
  return t.length <= 40 && !/[a-z0-9*]/.test(t) && /[A-Z]{3,}/.test(t);
};

export function toWhatsAppText(line: string): string {
  let out = line
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1: $2"); // [text](url) -> text: url
  const heading = out.match(/^#{1,6}\s+(.+)$/);
  if (heading) out = `**${heading[1].replace(/\*/g, "")}**`;
  else if (isSectionTitle(out)) out = `**${out.trim()}**`;
  return out;
}

export function formatForWhatsApp(reply: string, rows: ListingRow[] = []): string {
  const text = reply.replace(/\r\n/g, "\n").trim();
  if (!text) return "No results found.";
  return text
    .split(/\n{2,}/)
    .map((block) => formatListingCard(block, rows) ?? block.split("\n").map(toWhatsAppText).join("\n"))
    .join("\n\n");
}