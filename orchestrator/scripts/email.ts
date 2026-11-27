// emailDraftAgent's formatting (handbook Week 9).
//
// Builds a client email from content the other agents already produced: listing cards from the
// last search, a market report, or both. It is a template on purpose. Every number in the email
// comes straight from the Week 4 / Week 5 output, so the model can't change a price, and drafting
// costs nothing. Nothing is sent. The user copies the draft into their own email.

export interface EmailSection {
  kind: "listings" | "market";
  title: string; // "Condos in Irvine · up to $1.2M" or "Pasadena"
  body: string; // listing cards or the market report, as the agent printed it
  count?: number; // number of listings, for the subject and intro
}

export interface EmailInput {
  recipient: string | null;
  sections: EmailSection[];
}

// "Draft an email to Sarah about...", "email my client Priya these homes", "for my client, Ana"
export function findRecipient(text: string): string | null {
  const m = text.match(/\b(?:to|client|buyer|seller)\s*,?\s+([A-Z][a-z]{1,20})\b/g);
  if (!m) return null;
  for (const hit of m) {
    const name = hit.replace(/^(to|client|buyer|seller)\s*,?\s+/i, "");
    if (!NOT_NAMES.has(name.toLowerCase())) return name;
  }
  return null;
}

// Words that can follow "to" or "for" but are not a person's name.
const NOT_NAMES = new Set([
  "my", "me", "the", "a", "an", "them", "him", "her", "this", "these", "that", "those", "buy", "sell",
  "homes", "condos", "houses", "listings", "sale", "rent", "summarize", "share", "send", "include",
  "market", "irvine", "pasadena", "tustin", "anaheim", "santa", "san", "los", "long", "newport", "orange",
  "riverside", "glendale", "burbank", "torrance", "fullerton", "costa", "huntington", "laguna", "mission",
]);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function subjectLine(sections: EmailSection[]): string {
  const listings = sections.find((s) => s.kind === "listings");
  const market = sections.find((s) => s.kind === "market");
  if (listings && market) return `Listings and market update: ${market.title}`;
  if (listings) return `${plural(listings.count ?? 0, "home")} for you: ${listings.title}`;
  return `Market update: ${market?.title ?? "your area"}`;
}

export function buildEmail({ recipient, sections }: EmailInput): string {
  const lines: string[] = [
    "Here is a draft. Nothing has been sent.",
    "",
    `Subject: ${subjectLine(sections)}`,
    "",
    recipient ? `Hi ${recipient},` : "Hi,",
    "",
  ];

  for (const s of sections) {
    if (s.kind === "listings") {
      lines.push(
        `Here ${s.count === 1 ? "is 1 active listing" : `are ${s.count} active listings`} that match what you're looking for (${s.title}):`,
        "", s.body, "",
      );
    } else {
      lines.push(
        `Here is a quick look at the ${s.title} market, based on recent MLS sales:`,
        "", s.body, "",
      );
    }
  }

  const hasListings = sections.some((s) => s.kind === "listings");
  lines.push(
    hasListings
      ? "Let me know if you'd like to see any of these in person, or if you want me to adjust the search."
      : "Let me know if you have any questions or want to talk through what this means for you.",
    "",
    "Best,",
    "[Your name]",
  );
  return lines.join("\n");
}

// Market reports from Week 5 end with tips for the chat ("Ask me..."). Those don't belong in an
// email, so lines that talk to the chat user are dropped.
export function cleanForEmail(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^\s*(ask me|reply |say "|try asking|you can (also )?ask)/i.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}