// Connects the email agent to the real pieces: MySQL (Week 3), the Week 4 saved searches,
// the drafts folder and Gmail.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "../../mls-search/scripts/db.ts";
import { readSession } from "../../orchestrator/scripts/agents.ts";
import { describeFilters, PAGE_SIZE } from "../../conversational-search/scripts/agent.ts";
import type { SessionStore } from "../../conversational-search/scripts/session.ts";
import { createFileDraftStore } from "./drafts.ts";
import { gmailTransport } from "./mailer.ts";
import type { QueryFn } from "./guardrails.ts";
import type { EmailAgentDeps } from "./handler.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// db.ts loads .env when it's imported. This is only a fallback for the email settings.
if (!process.env.EMAIL_USER) {
  try { process.loadEnvFile(path.join(ROOT, ".env")); } catch { /* no .env file */ }
}

export function buildEmailAgentDeps(sessions: SessionStore): EmailAgentDeps {
  return {
    query: query as QueryFn,
    mailer: {
      store: createFileDraftStore(path.join(ROOT, "email-agent", "drafts")),
      transport: () => gmailTransport(),
      from: process.env.EMAIL_USER ?? "",
    },
    savedSearch(userId) {
      const s = readSession(sessions, userId);
      if (!s?.lastResults?.length) return null;
      return { rows: s.lastResults, title: describeFilters(s), pageStart: ((Number(s.page) || 1) - 1) * PAGE_SIZE };
    },
  };
}