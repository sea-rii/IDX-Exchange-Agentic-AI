// Safety guardrails (handbook Week 11, "Safety Rules — Non-Negotiable").
//
//   NEVER                                         ALWAYS
//   Send emails without explicit user approval -> drafts only; sending needs the approval code (drafts.ts)
//   Expose API keys or credentials in logs     -> redactSecrets() on every log line and error
//   Export or bulk-download full MLS datasets  -> safeQuery(): read-only SQL, LIMIT 50 or less
//   Operate autonomously without oversight     -> every outbound action waits for the user
//
// Everything here is plain functions, so tests/email.test.ts can check each rule.

export const MAX_ROWS = 50;

// ---------- SQL: read-only and at most 50 rows ----------

export type QueryFn = <T>(sql: string, params?: (string | number)[]) => Promise<T[]>;

export class GuardrailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardrailError";
  }
}

const WRITE_WORDS =
  /\b(insert|update|delete|replace|drop|alter|create|truncate|rename|grant|revoke|load\s+data|call|handler|lock|unlock|set)\b/i;

// Comments and quoted text are removed before checking, so 'Delete Street' in a value doesn't
// trip the check and a keyword hidden in a comment can't slip past it.
function stripForCheck(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(--|#)[^\n]*/g, " ")
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

export function checkSql(sql: string): void {
  const s = stripForCheck(sql).trim();
  if (!/^(select|with)\b/i.test(s)) throw new GuardrailError("Only SELECT queries are allowed.");
  if (/;\s*\S/.test(s)) throw new GuardrailError("Only one statement per query is allowed.");
  if (WRITE_WORDS.test(s)) throw new GuardrailError("Queries can't change data.");
  if (/\binto\s+(out|dump)file\b/i.test(s)) throw new GuardrailError("Queries can't write files.");

  // The last LIMIT in the query is the one for the outer SELECT.
  const limits = [...s.matchAll(/\blimit\s+(\d+)(?:\s*,\s*(\d+))?/gi)];
  if (!limits.length) throw new GuardrailError(`Every query needs LIMIT ${MAX_ROWS} or less.`);
  const last = limits[limits.length - 1];
  const n = Number(last[2] ?? last[1]);
  if (n > MAX_ROWS) throw new GuardrailError(`LIMIT ${n} is over the ${MAX_ROWS}-row maximum.`);
}

// Wraps the Week 3 query() so every query from the email agent goes through checkSql(),
// and never returns more than 50 rows even if a check is missed.
export function safeQuery(query: QueryFn): QueryFn {
  return (async <T>(sql: string, params: (string | number)[] = []) => {
    checkSql(sql);
    const rows = await query<T>(sql, params);
    return rows.slice(0, MAX_ROWS);
  }) as QueryFn;
}

// ---------- Bulk export requests ----------

// "export all listings", "download the full MLS dataset", "send me the whole california_sold table"
export function isBulkExportRequest(text: string): boolean {
  const t = text.toLowerCase();
  const verb = /\b(export|download|dump|extract|scrape|copy|send|email|give)\b/.test(t);
  const all = /\b(all|every|entire|whole|full|complete)\b/.test(t);
  const data =
    /\b(listings?|records?|rows?|data(set|base)?|mls|tables?|rets_property|california_sold|sales|properties)\b/.test(t);
  const file = /\b(csv|excel|xlsx|spreadsheet|json|sql dump)\b/.test(t);
  return verb && data && (all || file);
}

export const BULK_EXPORT_REPLY =
  "Sorry, I can't export or send full MLS datasets. I can show up to 50 results at a time, " +
  "or draft an email with a market report or a few listings.";

// ---------- Email addresses ----------

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

// One plain address only. Newlines, commas and angle brackets are rejected so nobody can add
// a hidden Cc/Bcc line or a second recipient.
export function validateRecipient(raw: string): string {
  const email = raw.trim();
  if (/[\r\n,;<>\s]/.test(email)) throw new GuardrailError("Use one plain email address.");
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new GuardrailError(`"${email}" isn't a valid email address.`);
  return email.toLowerCase();
}

export function findEmailAddresses(text: string): string[] {
  return [...text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g)].map((m) => m[0]);
}

// Subjects go into an email header, so line breaks are removed.
export function cleanSubject(subject: string): string {
  return subject.replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 150);
}

// ---------- Secrets ----------

const SECRET_ENV = ["EMAIL_PASSWORD", "OPENAI_API_KEY", "MYSQL_PASSWORD", "WHATSAPP_TOKEN"];

// Replaces secret values from .env, plus anything that looks like an API key, with [REDACTED].
export function redactSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  for (const name of SECRET_ENV) {
    const value = env[name];
    if (!value || value.length < 4) continue;
    out = out.split(value).join("[REDACTED]");
    // Gmail shows app passwords with spaces ("abcd efgh ijkl mnop"), but they work without them.
    const compact = value.replace(/\s+/g, "");
    if (compact !== value && compact.length >= 4) out = out.split(compact).join("[REDACTED]");
  }
  return out
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]")
    .replace(/(pass(word)?|pwd|secret|token|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$3[REDACTED]");
}

export type Logger = (message: string) => void;

// The only logger the email agent uses.
export function safeLog(message: string, err?: unknown, write: Logger = (m) => console.error(m)): void {
  const detail = err === undefined ? "" : " " + (err instanceof Error ? err.message : String(err));
  write(redactSecrets(message + detail));
}