// WhatsApp message handler (handbook Week 10).
//
// onWhatsAppMessage() is the handbook's function: one WhatsApp message in, one formatted
// WhatsApp reply out. It sends the message through the Week 9 orchestrator, then formats the
// reply for WhatsApp. If anything fails, the user gets a short, friendly message instead of a
// stack trace, and the real error is logged for you.
//
// The handbook also calls sendTypingIndicator(). OpenClaw's WhatsApp channel already shows
// "typing..." while the agent works, so there is nothing to send here.
import type { ListingRow } from "../../mls-search/scripts/format.ts";
import { formatForWhatsApp } from "./format.ts";

export interface WhatsAppDeps {
  // Week 9 orchestrate(), already wired to all five agents.
  orchestrate: (text: string, userId: string) => Promise<{ reply: string }>;
  // The listings from this user's last search (from the Week 4 session file), used to add
  // sqft and days on market to the listing cards.
  lastResults: (userId: string) => ListingRow[] | undefined;
  log?: (message: string, err: unknown) => void;
}

export const EMPTY_REPLY =
  "Hi! I can search homes, answer market questions and explain real estate terms.\n" +
  'Try: **3 bed homes in Irvine under $1.5M** or **Is Pasadena a buyer\'s market?**';

export const ERROR_REPLY = "Sorry, I hit an issue. Please try again.";
export const DB_DOWN_REPLY = "Sorry, the listings database is offline right now. Please try again in a bit.";

// "+1 (555) 123-4567" and "15551234567" are the same person, so they share one session.
// (Session file names are a hash of this id, so phone numbers are never saved as file names.)
export function normalizeUser(raw: string): string {
  const t = raw.trim();
  const phone = t.replace(/[\s()\-.]/g, "");
  if (/^\+?\d{7,15}$/.test(phone)) return "whatsapp:" + (phone.startsWith("+") ? phone : "+" + phone);
  return t || "whatsapp-local";
}

export function friendlyError(err: unknown): string {
  const code = (err as { code?: string })?.code;
  if (code === "ECONNREFUSED" || code === "ER_ACCESS_DENIED_ERROR" || code === "PROTOCOL_CONNECTION_LOST") {
    return DB_DOWN_REPLY;
  }
  return ERROR_REPLY;
}

export async function onWhatsAppMessage(message: string, userId: string, deps: WhatsAppDeps): Promise<string> {
  const text = message.trim();
  // A photo, sticker or voice note arrives with no text.
  if (!text) return EMPTY_REPLY;

  try {
    const result = await deps.orchestrate(text, userId);
    let rows: ListingRow[] = [];
    try { rows = deps.lastResults(userId) ?? []; } catch { /* cards still format without it */ }
    return formatForWhatsApp(result.reply, rows);
  } catch (err) {
    (deps.log ?? ((m, e) => console.error(m, e)))("Orchestration error:", err);
    return friendlyError(err);
  }
}