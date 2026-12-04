// Email tool with an approval gate (handbook Week 11).
//
//   STEP 1  draftEmail()         -> saves a draft, status "pending_approval". Never sends.
//   STEP 2  sendApprovedEmail()  -> sends, but only with an approval that matches the draft:
//                                   same user, right code, not expired, not already sent.
//
// approveAndSend() is what runs when the user replies "SEND K7QF". It does all the checks,
// then calls sendApprovedEmail(). The mail transport is passed in, so tests use a fake one and
// can count exactly how many emails were sent.
import nodemailer from "nodemailer";
import { createDraft, findByCode, type DraftStore, type EmailDraft } from "./drafts.ts";
import { cleanSubject, redactSecrets, safeLog, validateRecipient } from "./guardrails.ts";

export interface MailTransport {
  sendMail(mail: { from: string; to: string; subject: string; html: string; text: string }): Promise<{ messageId?: string }>;
}

export interface MailerDeps {
  store: DraftStore;
  transport: () => MailTransport; // only created when an approved email is actually sent
  from: string;
  dailyLimit?: number;
  now?: () => number;
  log?: (message: string) => void;
}

export const DAILY_LIMIT = Number(process.env.EMAIL_DAILY_LIMIT ?? 20);

// The handbook's transporter, made only when it's needed so tests and drafts never touch Gmail.
// EMAIL_PASSWORD is a Gmail App Password, not your normal password.
export function gmailTransport(env: NodeJS.ProcessEnv = process.env): MailTransport {
  if (!env.EMAIL_USER || !env.EMAIL_PASSWORD) {
    throw new Error("EMAIL_USER and EMAIL_PASSWORD are missing from .env");
  }
  return nodemailer.createTransport({
    service: "gmail",
    auth: { user: env.EMAIL_USER, pass: env.EMAIL_PASSWORD.replace(/\s+/g, "") },
  });
}

// ---------- STEP 1: Draft — never send without approval ----------

export function draftEmail(
  input: { userId: string; to: string; subject: string; html: string; text: string; kind: EmailDraft["kind"] },
  deps: Pick<MailerDeps, "store" | "now">,
): { draft: EmailDraft; status: "pending_approval" } {
  const draft = createDraft(
    { ...input, to: validateRecipient(input.to), subject: cleanSubject(input.subject) },
    deps.store,
    deps.now?.() ?? Date.now(),
  );
  return { draft, status: "pending_approval" };
}

// ---------- STEP 2: Send only after explicit human confirmation ----------

export interface Approval {
  userId: string;
  code: string;
}

export async function sendApprovedEmail(draft: EmailDraft, approval: Approval, deps: MailerDeps): Promise<EmailDraft> {
  // Checked again here, so this function can't be called on its own to skip approval.
  if (draft.status !== "pending_approval") throw new Error(`Draft is ${draft.status}, not waiting for approval.`);
  if (approval.userId !== draft.userId || approval.code.toUpperCase() !== draft.approvalCode) {
    throw new Error("Approval doesn't match this draft.");
  }

  const now = deps.now?.() ?? Date.now();
  deps.store.save({ ...draft, status: "sending" }); // a second "SEND" can't send it twice
  try {
    const info = await deps.transport().sendMail({
      from: deps.from,
      to: validateRecipient(draft.to),
      subject: cleanSubject(draft.subject),
      html: draft.html,
      text: draft.text,
    });
    const sent: EmailDraft = { ...draft, status: "sent", sentAt: now, messageId: info.messageId };
    deps.store.save(sent);
    return sent;
  } catch (err) {
    const error = redactSecrets((err as Error)?.message ?? String(err));
    deps.store.save({ ...draft, status: "failed", error });
    safeLog("Email send failed:", err, deps.log);
    throw new Error(error);
  }
}

export function sentInLastDay(store: DraftStore, now: number): number {
  return store.all().filter((d) => (d.status === "sent" || d.status === "sending") && now - (d.sentAt ?? d.createdAt) < 86_400_000).length;
}

// The reply to "SEND K7QF". Returns the message to show the user.
export async function approveAndSend(code: string, userId: string, deps: MailerDeps): Promise<string> {
  const now = deps.now?.() ?? Date.now();
  const c = code.trim().toUpperCase();
  const draft = findByCode(deps.store, c);

  if (!draft) {
    const old = deps.store.all().find((d) => d.approvalCode === c && d.userId === userId);
    if (old?.status === "sent") return `That email was already sent to ${old.to}.`;
    if (old?.status === "cancelled") return "That draft was cancelled, so nothing was sent.";
    if (old?.status === "failed") return "That email failed to send earlier. Ask me to draft it again.";
    return `I don't have a draft waiting with code ${c}. Nothing was sent.`;
  }
  // Someone else's code: answer as if it doesn't exist.
  if (draft.userId !== userId) return `I don't have a draft waiting with code ${c}. Nothing was sent.`;
  if (draft.expiresAt <= now) {
    deps.store.save({ ...draft, status: "cancelled", error: "approval expired" });
    return "That draft expired before it was approved, so nothing was sent. Ask me to draft it again.";
  }
  const limit = deps.dailyLimit ?? DAILY_LIMIT;
  if (sentInLastDay(deps.store, now) >= limit) {
    return `The daily limit of ${limit} emails has been reached, so nothing was sent. Try again tomorrow.`;
  }

  try {
    const sent = await sendApprovedEmail(draft, { userId, code: c }, deps);
    return `✅ Sent to ${sent.to}.\nSubject: ${sent.subject}`;
  } catch (err) {
    return `The email couldn't be sent: ${(err as Error).message}\nThe draft was not sent.`;
  }
}

export function cancelDraft(code: string, userId: string, store: DraftStore): string {
  const c = code.trim().toUpperCase();
  const draft = findByCode(store, c);
  if (!draft || draft.userId !== userId) return `I don't have a draft waiting with code ${c}.`;
  store.save({ ...draft, status: "cancelled" });
  return `Cancelled. The email to ${draft.to} was not sent.`;
}