// Email drafts waiting for approval (handbook Week 11, STEP 1).
//
// Every email starts as a draft with status "pending_approval" and a short approval code.
// The preview shown to the user ends with "Reply SEND K7QF to send it". Only that exact reply,
// from the same user, before the code expires, moves the draft on to sending (see mailer.ts).
//
// Drafts are saved as JSON files in email-agent/drafts/ (git-ignored, since they hold client
// email addresses). The store is passed in, so tests use an in-memory one.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type DraftStatus = "pending_approval" | "sending" | "sent" | "cancelled" | "failed";

export interface EmailDraft {
  id: string;
  userId: string; // who asked for it; only they can approve it
  to: string;
  subject: string;
  html: string;
  text: string; // plain-text version, also used for the preview
  kind: "market_report" | "listings" | "property_summary";
  status: DraftStatus;
  approvalCode: string;
  createdAt: number;
  expiresAt: number;
  sentAt?: number;
  messageId?: string;
  error?: string;
}

export interface DraftStore {
  get(id: string): EmailDraft | undefined;
  save(draft: EmailDraft): void;
  all(): EmailDraft[];
}

export const APPROVAL_MINUTES = Number(process.env.EMAIL_APPROVAL_MINUTES ?? 30);

// No 0/O or 1/I, so the code is easy to read and type on a phone.
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newApprovalCode(length = 4): string {
  let code = "";
  for (let i = 0; i < length; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  return code;
}

export function createDraft(
  fields: Pick<EmailDraft, "userId" | "to" | "subject" | "html" | "text" | "kind">,
  store: DraftStore,
  now = Date.now(),
): EmailDraft {
  // Two pending drafts for the same user never share a code.
  const taken = new Set(store.all().filter((d) => d.status === "pending_approval").map((d) => d.approvalCode));
  let code = newApprovalCode();
  while (taken.has(code)) code = newApprovalCode();

  const draft: EmailDraft = {
    ...fields,
    id: crypto.randomUUID(),
    status: "pending_approval",
    approvalCode: code,
    createdAt: now,
    expiresAt: now + APPROVAL_MINUTES * 60_000,
  };
  store.save(draft);
  return draft;
}

export function findByCode(store: DraftStore, code: string): EmailDraft | undefined {
  const c = code.trim().toUpperCase();
  return store.all().find((d) => d.approvalCode === c && d.status === "pending_approval");
}

export function pendingFor(store: DraftStore, userId: string, now = Date.now()): EmailDraft[] {
  return store
    .all()
    .filter((d) => d.userId === userId && d.status === "pending_approval" && d.expiresAt > now)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function createMemoryDraftStore(): DraftStore {
  const m = new Map<string, EmailDraft>();
  return {
    get: (id) => (m.has(id) ? { ...m.get(id)! } : undefined),
    save: (d) => { m.set(d.id, { ...d }); },
    all: () => [...m.values()].map((d) => ({ ...d })),
  };
}

export function createFileDraftStore(dir: string): DraftStore {
  const file = (id: string) => path.join(dir, `${id.replace(/[^a-z0-9-]/gi, "")}.json`);
  const read = (p: string): EmailDraft | undefined => {
    try { return JSON.parse(fs.readFileSync(p, "utf8")) as EmailDraft; } catch { return undefined; }
  };
  return {
    get: (id) => read(file(id)),
    save(d) {
      fs.mkdirSync(dir, { recursive: true });
      // Write to a temp file, then rename, so a crash never leaves half a draft.
      const tmp = file(d.id) + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
      fs.renameSync(tmp, file(d.id));
    },
    all() {
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => read(path.join(dir, f)))
        .filter((d): d is EmailDraft => !!d);
    },
  };
}