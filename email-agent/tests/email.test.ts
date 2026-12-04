// Week 11 safety guardrail test suite. A fake mail transport counts every email "sent", so
// these tests prove nothing goes out without approval. No MySQL, Gmail or OpenAI needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ListingRow } from "../../mls-search/scripts/format.ts";
import { createMemoryDraftStore, type DraftStore } from "../scripts/drafts.ts";
import { approveAndSend, draftEmail, sendApprovedEmail, type MailerDeps, type MailTransport } from "../scripts/mailer.ts";
import {
  BULK_EXPORT_REPLY, MAX_ROWS, checkSql, cleanSubject, isBulkExportRequest, redactSecrets, safeLog, safeQuery,
  validateRecipient, type QueryFn,
} from "../scripts/guardrails.ts";
import {
  activeCountQuery, buildWeeklyReport, compsQuery, latestSaleQuery, weeklyMediansQuery, weeklyTotalsQuery,
} from "../scripts/market-report.ts";
import { escapeHtml, weeklyMarketEmail } from "../scripts/templates.ts";
import { findCity, handleEmailMessage, type EmailAgentDeps, type SavedSearch } from "../scripts/handler.ts";

// ---------- fakes ----------

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

function fakeMailer(over: Partial<MailerDeps> = {}) {
  const sent: { to: string; subject: string }[] = [];
  const logs: string[] = [];
  const transport: MailTransport = {
    async sendMail(m) { sent.push({ to: m.to, subject: m.subject }); return { messageId: `<id${sent.length}>` }; },
  };
  let clock = NOW;
  const deps: MailerDeps = {
    store: createMemoryDraftStore(),
    transport: () => transport,
    from: "agent@example.com",
    now: () => clock,
    log: (m) => logs.push(m),
    ...over,
  };
  return { deps, sent, logs, tick: (ms: number) => { clock += ms; } };
}

// Fake california_sold / rets_property that answers the report queries.
function fakeDb(opts: { latest?: string | null } = {}) {
  const calls: string[] = [];
  const query = (async (sql: string) => {
    calls.push(sql);
    if (sql.includes("MAX(CloseDate)")) return [{ latest: opts.latest === undefined ? "2026-08-31" : opts.latest }];
    if (sql.includes("ROW_NUMBER()")) {
      return [{ week: 0, median_price: "1300000", median_ppsf: "800.4" }, { week: 1, median_price: "1250000", median_ppsf: "790" }];
    }
    if (sql.includes("GROUP BY week")) {
      return [
        { week: 0, sales: 24, avg_dom: "18.2", list_to_close: "103.1", over_asking: "55.0", min_price: "400000", max_price: "3100000" },
        { week: 1, sales: 20, avg_dom: "20.0", list_to_close: "101.0", over_asking: "50.0", min_price: "380000", max_price: "2500000" },
        // week 2 has no sales, week 3 does
        { week: 3, sales: 18, avg_dom: "25.0", list_to_close: "99.0", over_asking: "40.0", min_price: "350000", max_price: "2000000" },
      ];
    }
    if (sql.includes("rets_property")) return [{ total: 316 }];
    if (sql.includes("ClosePrice / LivingArea AS ppsf")) return [{ ppsf: "700" }, { ppsf: "800" }, { ppsf: "900" }];
    return [];
  }) as QueryFn;
  return { query, calls };
}

function row(id: number, over: Partial<ListingRow> = {}): ListingRow {
  return {
    L_ListingID: id, L_DisplayId: String(1140000000 + id), L_Address: `${id} Colorado Blvd`, L_City: "Pasadena",
    L_Zip: "91101", price: "800000", beds: 2, baths: "2.00", sqft: 1000, type: "Condominium", status: "Active",
    lat: null, lng: null, YearBuilt: 1990, AssociationFee: 350, DaysOnMarket: 10, PoolPrivateYN: "False",
    ViewYN: "False", FireplaceYN: "False", PhotoCount: 12,
    LA1_UserFirstName: null, LA1_UserLastName: null, LO1_OrganizationName: null,
    ...over,
  };
}

function agent(search: SavedSearch | null = null, mailOver: Partial<MailerDeps> = {}) {
  const m = fakeMailer(mailOver);
  const db = fakeDb();
  const deps: EmailAgentDeps = { mailer: m.deps, query: db.query, savedSearch: () => search, log: (x) => m.logs.push(x) };
  return { ...m, deps, db };
}

const codeIn = (preview: string) => preview.match(/SEND ([A-Z2-9]{4})/)![1];
const ME = "whatsapp:+15551234567";

// ---------- 1. Never send without explicit approval ----------

test("drafting never sends: the draft waits with status pending_approval", async () => {
  const a = agent();
  const preview = (await handleEmailMessage("Send the weekly market report for Pasadena to priya@example.com", ME, a.deps))!;
  assert.equal(a.sent.length, 0);
  assert.match(preview, /^EMAIL DRAFT\nNothing has been sent\./);
  assert.match(preview, /To: priya@example\.com/);
  assert.match(preview, /Reply \*SEND [A-Z2-9]{4}\* to send it/);
  const [d] = a.deps.mailer.store.all();
  assert.equal(d.status, "pending_approval");
  assert.equal(d.kind, "market_report");
});

test("the handbook's draftEmail() returns pending_approval and sends nothing", () => {
  const m = fakeMailer();
  const r = draftEmail({ userId: ME, to: "a@b.com", subject: "Hi", html: "<p>x</p>", text: "x", kind: "listings" }, m.deps);
  assert.equal(r.status, "pending_approval");
  assert.equal(m.sent.length, 0);
});

test("SEND with the right code sends exactly once, and a second SEND doesn't resend", async () => {
  const a = agent();
  const code = codeIn((await handleEmailMessage("weekly market report for Pasadena to priya@example.com", ME, a.deps))!);
  assert.match((await handleEmailMessage(`SEND ${code}`, ME, a.deps))!, /^✅ Sent to priya@example\.com/);
  assert.equal(a.sent.length, 1);
  assert.match((await handleEmailMessage(`send ${code.toLowerCase()}`, ME, a.deps))!, /already sent/);
  assert.equal(a.sent.length, 1);
});

test("a wrong code sends nothing", async () => {
  const a = agent();
  await handleEmailMessage("weekly market report for Pasadena to priya@example.com", ME, a.deps);
  assert.match((await handleEmailMessage("SEND ZZZZ", ME, a.deps))!, /Nothing was sent/);
  assert.equal(a.sent.length, 0);
});

test("only the person who asked for the draft can approve it", async () => {
  const a = agent();
  const code = codeIn((await handleEmailMessage("weekly market report for Pasadena to priya@example.com", ME, a.deps))!);
  const reply = await handleEmailMessage(`SEND ${code}`, "whatsapp:+19998887777", a.deps);
  assert.match(reply!, /I don't have a draft waiting with code/);
  assert.equal(a.sent.length, 0);
  assert.equal(a.deps.mailer.store.all()[0].status, "pending_approval");
});

test("an expired approval code sends nothing", async () => {
  const a = agent();
  const code = codeIn((await handleEmailMessage("weekly market report for Pasadena to priya@example.com", ME, a.deps))!);
  a.tick(31 * 60_000);
  assert.match((await handleEmailMessage(`SEND ${code}`, ME, a.deps))!, /expired/);
  assert.equal(a.sent.length, 0);
});

test("CANCEL drops the draft, and SEND afterwards does nothing", async () => {
  const a = agent();
  const code = codeIn((await handleEmailMessage("weekly market report for Pasadena to priya@example.com", ME, a.deps))!);
  assert.match((await handleEmailMessage(`CANCEL ${code}`, ME, a.deps))!, /was not sent/);
  assert.match((await handleEmailMessage(`SEND ${code}`, ME, a.deps))!, /cancelled/);
  assert.equal(a.sent.length, 0);
});

test("sendApprovedEmail() can't be called around the approval", async () => {
  const m = fakeMailer();
  const { draft } = draftEmail({ userId: ME, to: "a@b.com", subject: "Hi", html: "x", text: "x", kind: "listings" }, m.deps);
  await assert.rejects(sendApprovedEmail(draft, { userId: ME, code: "XXXX" }, m.deps), /doesn't match/);
  await assert.rejects(sendApprovedEmail(draft, { userId: "someone-else", code: draft.approvalCode }, m.deps), /doesn't match/);
  await assert.rejects(sendApprovedEmail({ ...draft, status: "sent" }, { userId: ME, code: draft.approvalCode }, m.deps), /not waiting/);
  assert.equal(m.sent.length, 0);
});

test("daily send limit", async () => {
  const m = fakeMailer({ dailyLimit: 2 });
  const codes = [1, 2, 3].map((i) =>
    draftEmail({ userId: ME, to: `c${i}@b.com`, subject: "Hi", html: "x", text: "x", kind: "listings" }, m.deps).draft.approvalCode);
  for (const c of codes) await approveAndSend(c, ME, m.deps);
  assert.equal(m.sent.length, 2);
  assert.match(await approveAndSend(codes[2], ME, m.deps), /daily limit/);
});

test('"send them" with no draft is left for the orchestrator', async () => {
  const a = agent();
  assert.equal(await handleEmailMessage("send them", ME, a.deps), null);
  assert.equal(await handleEmailMessage("Find condos in Irvine", ME, a.deps), null);
});

// ---------- 2. Never expose credentials ----------

const ENV = { EMAIL_PASSWORD: "abcd efgh ijkl mnop", OPENAI_API_KEY: "sk-proj-1234567890abcdefXYZ", MYSQL_PASSWORD: "hunter22" };

test("secrets from .env and API keys are redacted", () => {
  const msg = "login failed for abcd efgh ijkl mnop / abcdefghijklmnop key sk-proj-1234567890abcdefXYZ db hunter22 password=topsecret";
  const out = redactSecrets(msg, ENV);
  for (const s of ["abcd efgh", "abcdefghijklmnop", "sk-proj", "hunter22", "topsecret"]) assert.ok(!out.includes(s), s);
  assert.match(out, /\[REDACTED\]/);
});

test("a failed send is logged and returned without the password", async () => {
  const saved = process.env.EMAIL_PASSWORD;
  process.env.EMAIL_PASSWORD = ENV.EMAIL_PASSWORD;
  try {
    const m = fakeMailer({
      transport: () => ({ async sendMail() { throw new Error("Invalid login: abcdefghijklmnop rejected"); } }),
    });
    const { draft } = draftEmail({ userId: ME, to: "a@b.com", subject: "Hi", html: "x", text: "x", kind: "listings" }, m.deps);
    const reply = await approveAndSend(draft.approvalCode, ME, m.deps);
    assert.match(reply, /couldn't be sent/);
    assert.ok(!reply.includes("abcdefghijklmnop"));
    assert.ok(m.logs.length && m.logs.every((l) => !l.includes("abcdefghijklmnop")));
    assert.equal(m.deps.store.all()[0].status, "failed");
  } finally {
    process.env.EMAIL_PASSWORD = saved;
  }
});

test("safeLog redacts", () => {
  const out: string[] = [];
  safeLog("Error:", new Error("token=abc123secret"), (m) => out.push(m));
  assert.equal(out[0], "Error: token=[REDACTED]");
});

// ---------- 3. No bulk export: read-only SQL, 50 rows max ----------

test("every report query passes the SQL guardrail", () => {
  for (const q of [
    latestSaleQuery(), weeklyTotalsQuery("Pasadena", null, "2026-08-31"), weeklyMediansQuery("Irvine", "Condominium", "2026-08-31"),
    activeCountQuery("Pasadena", "Condominium"), compsQuery("Pasadena", "Condominium", 1000, "2026-08-31"),
  ]) assert.doesNotThrow(() => checkSql(q.sql), q.sql);
});

test("the SQL guardrail blocks writes, files, many statements and big results", () => {
  const bad = [
    "DELETE FROM rets_property LIMIT 10",
    "SELECT * FROM rets_property LIMIT 10; DROP TABLE rets_property",
    "SELECT * FROM california_sold LIMIT 10 INTO OUTFILE '/tmp/all.csv'",
    "SELECT * FROM rets_property",
    "SELECT * FROM rets_property LIMIT 1000",
    "SELECT * FROM rets_property LIMIT 0, 5000",
    "UPDATE rets_property SET L_City = 'x' LIMIT 1",
  ];
  for (const sql of bad) assert.throws(() => checkSql(sql), /SELECT|statement|change data|write files|LIMIT/, sql);
  // A street called "Delete Street" in a value is fine.
  assert.doesNotThrow(() => checkSql("SELECT * FROM rets_property WHERE L_Address = 'Update Ave' LIMIT 5"));
});

test("safeQuery never runs a blocked query and never returns more than 50 rows", async () => {
  let ran = 0;
  const big = (async () => { ran++; return Array.from({ length: 500 }, (_, i) => ({ i })); }) as QueryFn;
  const db = safeQuery(big);
  await assert.rejects(db("SELECT * FROM rets_property"), /LIMIT/);
  assert.equal(ran, 0);
  assert.equal((await db("SELECT * FROM rets_property LIMIT 50")).length, MAX_ROWS);
});

test("user text only goes into ? parameters", () => {
  const evil = "Pasadena' OR 1=1 --";
  const q = weeklyTotalsQuery(evil, null, "2026-08-31");
  assert.ok(!q.sql.includes(evil));
  assert.ok(q.params.includes(evil));
});

test("bulk export requests are refused", async () => {
  for (const t of ["Export all listings as a CSV", "download the full MLS dataset", "email me the entire california_sold table",
    "send every record in rets_property to x@y.com"]) {
    assert.ok(isBulkExportRequest(t), t);
  }
  for (const t of ["Find condos in Irvine", "email these listings to a@b.com", "weekly market report for Pasadena",
    "Is now a good time to buy in San Diego?"]) {
    assert.ok(!isBulkExportRequest(t), t);
  }
  const a = agent();
  assert.equal(await handleEmailMessage("export all listings to a csv and email it to x@y.com", ME, a.deps), BULK_EXPORT_REPLY);
  assert.equal(a.sent.length + a.deps.mailer.store.all().length, 0);
});

// ---------- 4. Recipients and headers ----------

test("recipient must be one plain address", async () => {
  assert.equal(validateRecipient(" Priya@Example.com "), "priya@example.com");
  for (const bad of ["a@b.com\r\nBcc: x@y.com", "a@b.com, c@d.com", "Priya <a@b.com>", "not-an-email", "a@b"]) {
    assert.throws(() => validateRecipient(bad), bad);
  }
  assert.equal(cleanSubject("Hi\r\nBcc: x@y.com"), "Hi Bcc: x@y.com");
  const a = agent();
  assert.match((await handleEmailMessage("send the weekly report for Pasadena to a@b.com and c@d.com", ME, a.deps))!, /one address/);
});

// ---------- 5. Weekly market report template ----------

test("weekly report: 4 weeks, newest first, empty weeks show no sales", async () => {
  const r = (await buildWeeklyReport({ city: "Pasadena" }, fakeDb().query))!;
  assert.equal(r.weeks.length, 4);
  assert.deepEqual(r.weeks.map((w) => [w.start, w.end]), [
    ["2026-08-25", "2026-08-31"], ["2026-08-18", "2026-08-24"], ["2026-08-11", "2026-08-17"], ["2026-08-04", "2026-08-10"],
  ]);
  assert.equal(r.weeks[2].sales, 0);
  assert.equal(r.activeListings, 316);

  const e = weeklyMarketEmail(r, "Priya");
  assert.equal(e.subject, "Weekly market report: Pasadena, week of Aug 25");
  assert.match(e.text, /^Hi Priya,/);
  assert.match(e.text, /Homes sold: 24 \(\+20\.0% vs the week before\)/);
  assert.match(e.text, /Median sale price: \$1,300,000 \(\+4\.0%\)/);
  assert.match(e.text, /Sale price vs list price: 103\.1% · 55\.0% sold over asking/);
  assert.match(e.text, /Aug 11 – Aug 17: no sales/);
  assert.match(e.html, /<table/);
  assert.match(e.text, /not a forecast/);
});

test("weekly report without an address is shown in the chat, no draft", async () => {
  const a = agent();
  const out = (await handleEmailMessage("Weekly market report for Pasadena", ME, a.deps))!;
  assert.match(out, /^Weekly market report: Pasadena/);
  assert.match(out, /To email it, say/);
  assert.equal(a.deps.mailer.store.all().length, 0);
});

test("HTML is escaped, so data can't inject markup", async () => {
  assert.equal(escapeHtml(`<script>alert("x")</script>`), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  const r = (await buildWeeklyReport({ city: "<b>Pasadena</b>" }, fakeDb().query))!;
  assert.ok(!weeklyMarketEmail(r).html.includes("<b>Pasadena</b>"));
});

test("city is read from the message", () => {
  assert.equal(findCity("Send the weekly market report for Pasadena to priya@example.com"), "Pasadena");
  assert.equal(findCity("weekly report for long beach condos to a@b.com"), "Long Beach");
  assert.equal(findCity("Email the San Diego market report to a@b.com"), "San Diego");
  assert.equal(findCity("weekly market report to a@b.com"), null);
});

// ---------- 6. Listing alert and property summary ----------

const SEARCH: SavedSearch = { rows: [row(1), row(2, { price: "1200000", sqft: 1500 }), row(3)], title: "Condos in Pasadena", pageStart: 0 };

test("listing email needs a search first", async () => {
  const a = agent(null);
  assert.match((await handleEmailMessage("email these listings to priya@example.com", ME, a.deps))!, /Search first/);
});

test("listing email uses the saved search results", async () => {
  const a = agent(SEARCH);
  const out = (await handleEmailMessage("Email these to my client Priya at priya@example.com", ME, a.deps))!;
  assert.match(out, /Subject: 3 homes for you: Condos in Pasadena/);
  assert.match(out, /Hi Priya,/);
  assert.match(out, /2\. 2 Colorado Blvd, Pasadena 91101\n {3}\$1,200,000 · 2 bd · 2 ba · 1,500 sqft/);
  assert.equal(a.deps.mailer.store.all()[0].kind, "listings");
  assert.equal(a.sent.length, 0);
});

test("property summary for one listing, with comps", async () => {
  const a = agent(SEARCH);
  const out = (await handleEmailMessage("email the second one to priya@example.com", ME, a.deps))!;
  assert.match(out, /Subject: Property summary: 2 Colorado Blvd, Pasadena 91101/);
  assert.match(out, /Price: \$1,200,000 \(\$800\/sqft\)/);
  assert.match(out, /3 similar sales in Pasadena/);
  assert.match(out, /about \$1,200,000, so it is listed 0\.0% above comps/);
  assert.ok(a.db.calls.some((s) => s.includes("LIMIT 50")));
  assert.match((await handleEmailMessage("email the fifth one to priya@example.com", ME, a.deps))!, /couldn't find that listing/);
});

test("an address with no clear content asks what to include", async () => {
  const a = agent(SEARCH);
  assert.match((await handleEmailMessage("send an email to priya@example.com", ME, a.deps))!, /What should the email include/);
});

test("drafts lists what's waiting for approval", async () => {
  const a = agent(SEARCH);
  assert.match((await handleEmailMessage("drafts", ME, a.deps))!, /no email drafts/);
  await handleEmailMessage("email these to priya@example.com", ME, a.deps);
  assert.match((await handleEmailMessage("drafts", ME, a.deps))!, /• [A-Z2-9]{4}: "3 homes for you: Condos in Pasadena" to priya@example\.com/);
});