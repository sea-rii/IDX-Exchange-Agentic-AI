// Email agent (handbook Week 11). Runs before the Week 9 orchestrator for every message.
//
// handleEmailMessage() returns a reply if the message is for the email agent, or null to let
// the orchestrator handle it as before. It handles:
//
//   "Send the weekly market report for Pasadena to priya@example.com"   -> draft + preview
//   "Email these listings to priya@example.com"                         -> draft + preview
//   "Email the second one to priya@example.com"                         -> draft + preview
//   "Weekly market report for Irvine"                                   -> report in chat, no email
//   "SEND K7QF" / "CANCEL K7QF"                                         -> approve or drop a draft
//   "drafts"                                                            -> drafts waiting for approval
//   "Export all listings as a CSV"                                      -> refused (guardrail)
//
// Drafting never sends. The only path to sendApprovedEmail() is the user's "SEND <code>" reply.
import type { ListingRow } from "../../mls-search/scripts/format.ts";
import { approveAndSend, cancelDraft, draftEmail, type MailerDeps } from "./mailer.ts";
import { pendingFor } from "./drafts.ts";
import {
  BULK_EXPORT_REPLY, GuardrailError, findEmailAddresses, isBulkExportRequest, safeLog, type QueryFn,
} from "./guardrails.ts";
import { buildWeeklyReport, getComps } from "./market-report.ts";
import { listingsEmail, previewMessage, propertySummaryEmail, weeklyMarketEmail, type EmailContent } from "./templates.ts";

export interface SavedSearch {
  rows: ListingRow[]; // the listings on the page the user is looking at (Week 4 lastResults)
  title: string; // "Condos in Irvine · up to $1.2M"
  pageStart: number; // 0 on page 1, 5 on page 2, ... (card numbers are pageStart + 1, + 2, ...)
}

export interface EmailAgentDeps {
  mailer: MailerDeps;
  query: QueryFn; // Week 3 query(); wrapped in safeQuery() inside
  savedSearch: (userId: string) => SavedSearch | null;
  log?: (message: string) => void;
}

// ---------- reading the message ----------

const EMAIL_VERB = /\b(e-?mail|send|mail|draft|forward|share)\b/i;
const WEEKLY = /\bweekly\b|\bmarket report\b/i;

const TYPE_WORDS: [RegExp, string][] = [
  [/\bcondos?\b|\bcondominiums?\b/i, "Condominium"],
  [/\btown ?(homes?|houses?)\b/i, "Townhouse"],
  [/\bsingle[\s-]?family\b|\bhouses\b/i, "SingleFamilyResidence"],
];

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

// "weekly market report for Pasadena to ...", "the Long Beach market report", "report on San Diego condos"
export function findCity(text: string): string | null {
  const t = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ");
  const STOP = "to|and|for|this|last|week|weekly|please|market|report|stats|condos?|homes?|houses?|townhomes?|townhouses?|single|with|at|by";
  const after = t.match(new RegExp(`\\b(?:for|in|on|about)\\s+(?:the\\s+)?([A-Za-z][A-Za-z.'-]*(?:\\s+(?!(?:${STOP})\\b)[A-Za-z][A-Za-z.'-]*)*)`, "i"));
  if (after && !new RegExp(`^(${STOP}|my|me|him|her|them|it)$`, "i").test(after[1])) return titleCase(after[1].trim());
  // "the Pasadena market report"
  const before = t.match(/\b(?:the\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)\s+(?:weekly\s+)?(?:market|weekly)\b/);
  if (before && !/^(The|Send|Email|Draft|Weekly|Please|Mail)$/.test(before[1])) return before[1];
  return null;
}

export function findType(text: string): string | null {
  return TYPE_WORDS.find(([re]) => re.test(text))?.[1] ?? null;
}

// "my client Priya", "to Priya at priya@..." (a capitalized name, not the address itself)
export function findName(text: string): string | null {
  const m = text.match(/\b(?:client|buyer|seller|to)\s+([A-Z][a-z]{1,20})\b(?![@.])/);
  return m && !/^(The|My|This|These|Them|Her|Him)$/.test(m[1]) ? m[1] : null;
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5 };

// Which single listing the message points at, as an index into rows, or null.
export function pickListing(text: string, s: SavedSearch): number | null | "missing" {
  const mls = text.match(/\bmls\s*#?\s*([A-Za-z0-9]{5,})/i);
  if (mls) {
    const i = s.rows.findIndex((r) => String(r.L_DisplayId ?? "") === mls[1] || String(r.L_ListingID) === mls[1]);
    return i >= 0 ? i : "missing";
  }
  const word = text.match(/\bthe\s+(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)\b/i);
  if (word) {
    const w = word[1].toLowerCase();
    const i = w === "last" ? s.rows.length - 1 : ORDINALS[w] - 1;
    return s.rows[i] ? i : "missing";
  }
  const n = text.match(/(?:#|\bnumber\s+|\blisting\s+|\bhome\s+)(\d{1,3})\b/i);
  if (n) {
    const k = Number(n[1]);
    // Card numbers keep counting across pages ("#7" is the 2nd card on page 2).
    const i = k > s.pageStart && k <= s.pageStart + s.rows.length ? k - s.pageStart - 1 : k - 1;
    return s.rows[i] ? i : "missing";
  }
  return null;
}

const MULTI = /\b(these|them|those|all of them|listings|results|homes|houses|condos|properties|search)\b/i;

// ---------- replies ----------

const NO_SEARCH =
  "I don't have any listings from you yet. Search first (like \"3 bed homes in Irvine under $1.5M\"), " +
  'then say "email these to name@example.com".';

const WHAT_TO_SEND =
  "What should the email include? For example:\n" +
  "• \"send the weekly market report for Pasadena to name@example.com\"\n" +
  "• \"email these listings to name@example.com\" (after a search)\n" +
  "• \"email the second one to name@example.com\" (one listing with comps)";

async function draftAndPreview(content: EmailContent, kind: "market_report" | "listings" | "property_summary", to: string, userId: string, deps: EmailAgentDeps): Promise<string> {
  const { draft } = draftEmail({ userId, to, kind, ...content }, deps.mailer);
  return previewMessage(draft, deps.mailer.now?.() ?? Date.now());
}

async function weeklyReport(text: string, deps: EmailAgentDeps) {
  const city = findCity(text);
  if (!city) return { error: "Which city should the weekly market report cover? For example: \"weekly market report for Pasadena\"." };
  const report = await buildWeeklyReport({ city, type: findType(text) }, deps.query);
  if (!report) return { error: "There is no sold data in california_sold yet." };
  if (!report.weeks.some((w) => w.sales > 0)) {
    return { error: `I couldn't find any sales for ${city} in the last 4 weeks of the data. Check the spelling of the city.` };
  }
  return { report };
}

export async function handleEmailMessage(message: string, userId: string, deps: EmailAgentDeps): Promise<string | null> {
  const text = message.trim();
  if (!text) return null;

  // Approval replies. Only treated as one if this user really has a draft with that code,
  // so a message like "send them" still goes to the orchestrator.
  const approval = text.match(/^(send|approve|cancel)\s+([A-Za-z0-9]{4})\s*[.!]?$/i);
  if (approval) {
    const code = approval[2].toUpperCase();
    const mine = deps.mailer.store.all().some((d) => d.approvalCode === code && d.userId === userId);
    if (mine) {
      return /^cancel$/i.test(approval[1])
        ? cancelDraft(code, userId, deps.mailer.store)
        : approveAndSend(code, userId, deps.mailer);
    }
    // Typed in capitals like a code ("SEND K7QF") but it isn't one of theirs: say so, and send nothing.
    if (/^[A-HJ-NP-Z2-9]{4}$/.test(approval[2])) return `I don't have a draft waiting with code ${code}. Nothing was sent.`;
  }

  if (/^(my\s+)?(email\s+)?drafts\??$/i.test(text)) {
    const pending = pendingFor(deps.mailer.store, userId, deps.mailer.now?.() ?? Date.now());
    if (!pending.length) return "You have no email drafts waiting for approval.";
    return ["Drafts waiting for approval:", ...pending.map((d) => `• ${d.approvalCode}: "${d.subject}" to ${d.to}`),
      "", "Reply SEND <code> to send one, or CANCEL <code> to drop it."].join("\n");
  }

  if (isBulkExportRequest(text)) return BULK_EXPORT_REPLY;

  const addresses = findEmailAddresses(text);
  const wantsWeekly = WEEKLY.test(text);
  if (!addresses.length && !wantsWeekly) return null; // not for the email agent

  try {
    if (addresses.length > 1) return "I can only draft an email to one address at a time. Which one should it go to?";
    const to = addresses[0] ?? null;
    const name = findName(text);

    // Weekly market report: draft it if there's an address, otherwise just show it in the chat.
    if (wantsWeekly || (to && /\bmarket\b/i.test(text))) {
      const r = await weeklyReport(text, deps);
      if ("error" in r) return r.error ?? null;
      const content = weeklyMarketEmail(r.report!, name);
      if (!to) {
        return `${content.subject}\n\n${content.text.split("\n").slice(2).join("\n")}\n\n` +
          `To email it, say "send the weekly market report for ${r.report!.city} to name@example.com".`;
      }
      return draftAndPreview(content, "market_report", to, userId, deps);
    }

    if (!to || !EMAIL_VERB.test(text)) return null;

    const s = deps.savedSearch(userId);
    const pick = s ? pickListing(text, s) : null;
    if (pick !== null) {
      if (!s?.rows.length) return NO_SEARCH;
      if (pick === "missing") return "I couldn't find that listing in your last search results. Which one do you mean?";
      const row = s.rows[pick];
      const comps = row.L_City
        ? await getComps({ city: row.L_City, type: row.type, sqft: Number(row.sqft) || 0 }, deps.query)
        : null;
      return draftAndPreview(propertySummaryEmail(row, comps, name), "property_summary", to, userId, deps);
    }
    if (MULTI.test(text)) {
      if (!s?.rows.length) return NO_SEARCH;
      return draftAndPreview(listingsEmail(s.rows, s.title, name), "listings", to, userId, deps);
    }
    return WHAT_TO_SEND;
  } catch (err) {
    if (err instanceof GuardrailError) return `I can't do that: ${err.message}`;
    safeLog("Email agent error:", err, deps.log);
    throw err;
  }
}