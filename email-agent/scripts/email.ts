// Email agent from the terminal (handbook Week 11). No OpenClaw or WhatsApp needed.
//
// Weekly report:  node email-agent/scripts/email.ts --report Pasadena
//                 node email-agent/scripts/email.ts --report Irvine --type Condominium --html report.html
//                 (--html saves the email as a file you can open in a browser to see the template)
// A message:      node email-agent/scripts/email.ts --user test 'send the weekly market report for Pasadena to me@example.com'
//                 node email-agent/scripts/email.ts --user test 'SEND K7QF'
// Drafts:         node email-agent/scripts/email.ts --user test drafts
//
// Use the same --user for the draft and the SEND reply, since only the person who asked for a
// draft can approve it.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { query, closePool } from "../../mls-search/scripts/db.ts";
import { createFileStore } from "../../conversational-search/scripts/session.ts";
import { buildEmailAgentDeps, ROOT } from "./deps.ts";
import { handleEmailMessage } from "./handler.ts";
import { buildWeeklyReport } from "./market-report.ts";
import { weeklyMarketEmail } from "./templates.ts";
import { redactSecrets, type QueryFn } from "./guardrails.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    user: { type: "string", default: "local" },
    report: { type: "string" },
    type: { type: "string" },
    html: { type: "string" },
  },
});

async function main() {
  if (values.report) {
    const report = await buildWeeklyReport({ city: values.report, type: values.type ?? null }, query as QueryFn);
    if (!report) return console.log("There is no sold data in california_sold yet.");
    const email = weeklyMarketEmail(report);
    console.log(`Subject: ${email.subject}\n\n${email.text}`);
    if (values.html) {
      const out = path.resolve(values.html);
      fs.writeFileSync(out, email.html);
      console.log(`\nSaved the HTML email to ${out}`);
    }
    return;
  }

  const text = positionals.join(" ").trim();
  if (!text) {
    console.error("Usage: node email-agent/scripts/email.ts --user <id> '<message>'  or  --report <city>");
    process.exitCode = 1;
    return;
  }
  const sessions = createFileStore(path.join(ROOT, "conversational-search", "sessions"));
  const reply = await handleEmailMessage(text, values.user!, buildEmailAgentDeps(sessions));
  console.log(reply ?? "That isn't an email request, so the orchestrator would answer it instead.");
}

try {
  await main();
} catch (err) {
  console.error("Error: " + redactSecrets((err as Error)?.message ?? String(err)));
  process.exitCode = 1;
} finally {
  await closePool();
}