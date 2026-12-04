// The web chat's message pipeline (handbook Week 12).
//
// It is the same flow as WhatsApp (Weeks 10–11): the email agent looks at every message first,
// and anything that isn't an email request goes to the Week 9 orchestrator. The only difference
// is that the web app also gets back which agents answered, so the page can show the routing.
//
// Plain functions with injected dependencies, so tests/web.test.ts runs without MySQL or OpenAI.

export const MAX_MESSAGE_LENGTH = 1000;

export interface RouteInfo {
  intent?: string;
  agents?: string[];
  reason?: string;
}

export interface PipelineDeps {
  email: (text: string, userId: string) => Promise<string | null>;
  orchestrate: (text: string, userId: string) => Promise<{ reply: string; route?: RouteInfo }>;
  agentLabels: Record<string, string>; // "search" -> "propertySearchAgent"
  log?: (message: string, err?: unknown) => void;
  now?: () => number;
}

export interface ChatTurn {
  reply: string;
  intent: string; // "search", "market", "mixed", "email", ... or "error"
  agents: string[]; // display names, e.g. ["propertySearchAgent", "marketStatsAgent"]
  parallel: boolean; // true when more than one agent ran at the same time
  approvalCode: string | null; // set when the reply is an email draft waiting for SEND <code>
  ms: number;
}

export const ERROR_REPLY = "Sorry, I hit an issue. Please try again.";

// Same alphabet as the Week 11 approval codes (no 0/O or 1/I).
const APPROVAL_RE = /\bSEND\s+([A-HJ-NP-Z2-9]{4})\b/;

// Browser ids look like "web:k3j9x2ab". Anything else becomes the shared local id.
export function cleanUserId(raw: unknown): string {
  return typeof raw === "string" && /^web:[a-z0-9]{6,32}$/.test(raw) ? raw : "web:local";
}

export function cleanMessage(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || text.length > MAX_MESSAGE_LENGTH) return null;
  return text;
}

export function findApprovalCode(reply: string): string | null {
  return reply.match(APPROVAL_RE)?.[1] ?? null;
}

export async function answer(text: string, userId: string, deps: PipelineDeps): Promise<ChatTurn> {
  const now = deps.now ?? Date.now;
  const start = now();
  // Only the Week 11 email agent makes drafts that can be sent, so only its replies get a code.
  const done = (t: Omit<ChatTurn, "ms" | "approvalCode">, fromEmailAgent = false): ChatTurn => ({
    ...t,
    approvalCode: fromEmailAgent ? findApprovalCode(t.reply) : null,
    ms: Math.max(0, Math.round(now() - start)),
  });

  try {
    const emailReply = await deps.email(text, userId);
    if (emailReply !== null) {
      return done({ reply: emailReply, intent: "email", agents: ["emailAgent"], parallel: false }, true);
    }

    const { reply, route } = await deps.orchestrate(text, userId);
    const names = (route?.agents ?? []).map((a) => deps.agentLabels[a] ?? a);
    return done({ reply, intent: route?.intent ?? "unknown", agents: names, parallel: names.length > 1 });
  } catch (err) {
    deps.log?.("Web chat error:", err);
    return done({ reply: ERROR_REPLY, intent: "error", agents: [], parallel: false });
  }
}