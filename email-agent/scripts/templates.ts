// Email templates (handbook Week 11 use cases).
//
//   weeklyMarketEmail()     weekly market report from california_sold
//   listingsEmail()         listing alert: the listings from the user's saved search
//   propertySummaryEmail()  one listing: address, price, beds/baths, size, photos, comps
//
// Each returns a subject, an HTML body (what the client sees) and a plain-text body (sent
// alongside the HTML, and shown as the preview in WhatsApp). Every number comes from the
// database, never from the model. All data is HTML-escaped.
import type { ListingRow } from "../../mls-search/scripts/format.ts";
import type { Comps, WeekStats, WeeklyReport } from "./market-report.ts";

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

// ---------- formatting ----------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
export const longDate = (d: string) => `${shortDate(d)}, ${d.slice(0, 4)}`;
export const money = (v: number | null) => (v === null ? "n/a" : "$" + Math.round(v).toLocaleString("en-US"));
const pct = (v: number | null) => (v === null ? "n/a" : `${v.toFixed(1)}%`);
const days = (v: number | null) => (v === null ? "n/a" : `${Math.round(v)} days`);
const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function change(now: number | null, before: number | null): string {
  if (now === null || before === null || before <= 0) return "n/a";
  const c = ((now - before) / before) * 100;
  return `${c >= 0 ? "+" : ""}${c.toFixed(1)}%`;
}

export function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const TYPE_LABELS: Record<string, string> = {
  SingleFamilyResidence: "Single family homes",
  Condominium: "Condos",
  Townhouse: "Townhomes",
};
export const typeLabel = (t: string | null) => (t ? TYPE_LABELS[t] ?? t : "All residential");

const greeting = (name: string | null) => (name ? `Hi ${name},` : "Hi,");

function wrapHtml(title: string, body: string, footer: string): string {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:8px;padding:24px;">
<h2 style="margin:0 0 16px;font-size:20px;color:#1d4ed8;">${escapeHtml(title)}</h2>
${body}
<p style="margin:24px 0 0;font-size:12px;color:#6b7280;">${escapeHtml(footer)}</p>
</div></body></html>`;
}

const p = (text: string) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;">${escapeHtml(text)}</p>`;

// ---------- weekly market report ----------

function weekLine(w: WeekStats): string {
  if (!w.sales) return `${shortDate(w.start)} – ${shortDate(w.end)}: no sales`;
  return `${shortDate(w.start)} – ${shortDate(w.end)}: ${w.sales} sales · median ${money(w.medianPrice)} · ${money(w.medianPpsf)}/sqft · ${days(w.avgDom)}`;
}

export function weeklyMarketEmail(r: WeeklyReport, recipientName: string | null = null): EmailContent {
  const [now, before] = r.weeks;
  const place = `${r.city} · ${typeLabel(r.type)}`;
  const range = `${shortDate(now.start)} – ${longDate(now.end)}`;
  const subject = `Weekly market report: ${r.city}, week of ${shortDate(now.start)}`;
  const footer = `Based on closed sales in the MLS data through ${longDate(r.latest)}. Past sales, not a forecast.`;

  const headline = now.sales
    ? [
        `Homes sold: ${now.sales} (${change(now.sales, before.sales)} vs the week before)`,
        `Median sale price: ${money(now.medianPrice)} (${change(now.medianPrice, before.medianPrice)})`,
        `Median price per sqft: ${money(now.medianPpsf)}`,
        `Average days on market: ${days(now.avgDom)}`,
        `Sale price vs list price: ${pct(now.listToClose)} · ${pct(now.overAsking)} sold over asking`,
        `Price range: ${money(now.minPrice)} to ${money(now.maxPrice)}`,
      ]
    : ["No homes sold this week."];
  const active = `Active listings right now: ${r.activeListings.toLocaleString("en-US")}`;

  const text = [
    greeting(recipientName),
    "",
    `Here is this week's market report for ${place}.`,
    "",
    `This week (${range})`,
    ...headline.map((l) => `- ${l}`),
    `- ${active}`,
    "",
    "Last 4 weeks",
    ...r.weeks.map((w) => `- ${weekLine(w)}`),
    "",
    "Let me know if you have any questions or want to talk through what this means for you.",
    "",
    footer,
  ].join("\n");

  const td = (v: string, bold = false) =>
    `<td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:14px;${bold ? "font-weight:bold;" : ""}">${escapeHtml(v)}</td>`;
  const th = (v: string) =>
    `<th style="padding:6px 8px;border-bottom:2px solid #d1d5db;font-size:13px;text-align:left;color:#4b5563;">${escapeHtml(v)}</th>`;
  const table = `<table style="width:100%;border-collapse:collapse;margin:8px 0 16px;">
<tr>${th("Week")}${th("Sales")}${th("Median price")}${th("$/sqft")}${th("Avg DOM")}</tr>
${r.weeks.map((w, i) => `<tr>${td(`${shortDate(w.start)} – ${shortDate(w.end)}`, i === 0)}${td(String(w.sales), i === 0)}${td(money(w.medianPrice), i === 0)}${td(money(w.medianPpsf), i === 0)}${td(days(w.avgDom), i === 0)}</tr>`).join("\n")}
</table>`;

  const html = wrapHtml(
    `Weekly Market Report: ${r.city}`,
    [
      p(greeting(recipientName)),
      p(`Here is this week's market report for ${place}.`),
      `<h3 style="margin:16px 0 8px;font-size:16px;">This week (${escapeHtml(range)})</h3>`,
      `<ul style="margin:0 0 12px;padding-left:20px;font-size:15px;line-height:1.6;">${[...headline, active].map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
      `<h3 style="margin:16px 0 8px;font-size:16px;">Last 4 weeks</h3>`,
      table,
      p("Let me know if you have any questions or want to talk through what this means for you."),
    ].join("\n"),
    footer,
  );

  return { subject, html, text };
}

// ---------- listing alert ----------

function listingFacts(r: ListingRow): string {
  const beds = num(r.beds);
  const baths = num(r.baths);
  const sqft = num(r.sqft);
  return [
    money(num(r.price)),
    beds === 0 ? "Studio" : beds !== null ? `${beds} bd` : null,
    baths !== null ? `${baths} ba` : null,
    sqft ? `${Math.round(sqft).toLocaleString("en-US")} sqft` : null,
  ].filter(Boolean).join(" · ");
}

const address = (r: ListingRow) => [r.L_Address, [r.L_City, r.L_Zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const mlsId = (r: ListingRow) => String(r.L_DisplayId ?? r.L_ListingID);

export function listingsEmail(rows: ListingRow[], searchTitle: string, recipientName: string | null = null): EmailContent {
  const count = rows.length;
  const subject = `${count} home${count === 1 ? "" : "s"} for you: ${searchTitle}`;
  const intro = `Here ${count === 1 ? "is 1 active listing" : `are ${count} active listings`} that match your search (${searchTitle}):`;
  const footer = "Listing details come from the MLS and can change. Let me know which ones you'd like to see.";

  const text = [
    greeting(recipientName), "", intro, "",
    ...rows.flatMap((r, i) => [`${i + 1}. ${address(r)}`, `   ${listingFacts(r)}`, `   MLS# ${mlsId(r)}`, ""]),
    "Let me know if you'd like to see any of these in person, or if you want me to adjust the search.",
    "", footer,
  ].join("\n");

  const cards = rows.map((r, i) => `<div style="border:1px solid #e5e7eb;border-radius:6px;padding:12px;margin:0 0 10px;">
<div style="font-weight:bold;font-size:15px;">${i + 1}. ${escapeHtml(address(r))}</div>
<div style="font-size:14px;margin-top:4px;">${escapeHtml(listingFacts(r))}</div>
<div style="font-size:12px;color:#6b7280;margin-top:4px;">MLS# ${escapeHtml(mlsId(r))}</div>
</div>`).join("\n");

  const html = wrapHtml(
    "New listings for you",
    [p(greeting(recipientName)), p(intro), cards,
      p("Let me know if you'd like to see any of these in person, or if you want me to adjust the search.")].join("\n"),
    footer,
  );
  return { subject, html, text };
}

// ---------- property summary ----------

export function propertySummaryEmail(r: ListingRow, comps: Comps | null, recipientName: string | null = null): EmailContent {
  const price = num(r.price);
  const sqft = num(r.sqft);
  const photos = num(r.PhotoCount);
  const dom = num(r.DaysOnMarket);
  const subject = `Property summary: ${address(r)}`;
  const footer = "Listing details come from the MLS and can change. Comps are past sales, not an appraisal.";

  const details = [
    `Price: ${money(price)}${price && sqft ? ` (${money(price / sqft)}/sqft)` : ""}`,
    `Beds / baths: ${listingFacts(r).split(" · ").slice(1).join(" · ") || "n/a"}`,
    r.YearBuilt ? `Year built: ${r.YearBuilt}` : null,
    num(r.AssociationFee) ? `HOA: ${money(num(r.AssociationFee))}/month` : null,
    dom !== null ? `Days on market: ${dom}` : null,
    photos !== null ? `Photos: ${photos} in the MLS listing` : null,
    `MLS#: ${mlsId(r)}`,
  ].filter((l): l is string => !!l);

  let compsLines: string[];
  if (comps && comps.count >= 3 && comps.medianPpsf && sqft) {
    const estimate = comps.medianPpsf * sqft;
    compsLines = [
      `${comps.count} similar sales in ${r.L_City} (${shortDate(comps.from)} – ${longDate(comps.to)}, size within 20%)`,
      `Median sold price per sqft: ${money(comps.medianPpsf)}`,
      `At that rate, this home would be about ${money(estimate)}` +
        (price ? `, so it is listed ${(Math.abs(price - estimate) / estimate * 100).toFixed(1)}% ${price >= estimate ? "above" : "below"} comps.` : "."),
    ];
  } else {
    compsLines = ["Not enough similar recent sales to compare."];
  }

  const text = [
    greeting(recipientName), "",
    `Here is a summary of ${address(r)}.`, "",
    ...details.map((l) => `- ${l}`), "",
    "Comparable sales", ...compsLines.map((l) => `- ${l}`), "",
    "Let me know if you'd like to see it in person.", "", footer,
  ].join("\n");

  const html = wrapHtml(
    address(r),
    [
      p(greeting(recipientName)),
      `<ul style="margin:0 0 12px;padding-left:20px;font-size:15px;line-height:1.6;">${details.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
      `<h3 style="margin:16px 0 8px;font-size:16px;">Comparable sales</h3>`,
      `<ul style="margin:0 0 12px;padding-left:20px;font-size:15px;line-height:1.6;">${compsLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
      p("Let me know if you'd like to see it in person."),
    ].join("\n"),
    footer,
  );
  return { subject, html, text };
}

// ---------- preview shown in WhatsApp ----------

export function previewMessage(d: { to: string; subject: string; text: string; approvalCode: string; expiresAt: number }, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((d.expiresAt - now) / 60_000));
  return [
    "EMAIL DRAFT",
    "Nothing has been sent.",
    "",
    `To: ${d.to}`,
    `Subject: ${d.subject}`,
    "",
    d.text,
    "",
    "─".repeat(24),
    `Reply *SEND ${d.approvalCode}* to send it, or *CANCEL ${d.approvalCode}* to drop it.`,
    `The code works for ${minutes} minutes, only from this chat.`,
  ].join("\n");
}