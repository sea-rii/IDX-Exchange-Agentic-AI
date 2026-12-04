// Tests for the web chat (handbook Week 12). No MySQL, OpenAI or browser needed.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { answer, cleanMessage, cleanUserId, findApprovalCode, ERROR_REPLY, type PipelineDeps } from "../scripts/pipeline.ts";
import { createHandler, isAllowedOrigin } from "../scripts/app.ts";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const LABELS = { search: "propertySearchAgent", market: "marketStatsAgent", knowledge: "ragAgent" };

function fakeDeps(over: Partial<PipelineDeps> = {}) {
  const calls: string[] = [];
  const deps: PipelineDeps = {
    email: async (text) => {
      calls.push("email");
      if (/@/.test(text)) return "Draft ready.\nReply SEND K7QF to send it, or CANCEL K7QF to drop it.";
      if (/^SEND K7QF$/.test(text)) return "Sent ✅";
      return null;
    },
    orchestrate: async (text) => {
      calls.push("orchestrate");
      if (/rising/.test(text)) return { reply: "LISTINGS\n\nHomes\n\nMARKET\n\nUp 3%", route: { intent: "mixed", agents: ["search", "market"] } };
      return { reply: "DOM means days on market.", route: { intent: "knowledge", agents: ["knowledge"] } };
    },
    agentLabels: LABELS,
    now: (() => { let t = 0; return () => (t += 250); })(),
    ...over,
  };
  return { deps, calls };
}

// ---------- pipeline ----------

test("email agent goes first; non-email messages go to the orchestrator", async () => {
  const { deps, calls } = fakeDeps();
  const t = await answer("What does DOM mean?", "web:abc123", deps);
  assert.deepEqual(calls, ["email", "orchestrate"]);
  assert.equal(t.intent, "knowledge");
  assert.deepEqual(t.agents, ["ragAgent"]);
  assert.equal(t.parallel, false);
  assert.equal(t.approvalCode, null);
});

test("mixed request shows both agents as parallel", async () => {
  const { deps } = fakeDeps();
  const t = await answer("Find homes in Pasadena and are prices rising?", "web:abc123", deps);
  assert.equal(t.intent, "mixed");
  assert.deepEqual(t.agents, ["propertySearchAgent", "marketStatsAgent"]);
  assert.equal(t.parallel, true);
  assert.equal(t.ms, 250);
});

test("email drafts return the approval code; the orchestrator never runs", async () => {
  const { deps, calls } = fakeDeps();
  const t = await answer("send the weekly report for Pasadena to a@b.com", "web:abc123", deps);
  assert.equal(t.intent, "email");
  assert.equal(t.approvalCode, "K7QF");
  assert.deepEqual(calls, ["email"]);
});

test("the approval code only comes from email agent replies", async () => {
  const { deps } = fakeDeps({ orchestrate: async () => ({ reply: "Reply SEND K7QF", route: { intent: "email", agents: ["email"] } }) });
  const t = await answer("draft an email to Sarah", "web:abc123", { ...deps, email: async () => null });
  assert.equal(t.approvalCode, null);
});

test("errors give the standard reply and don't leak details", async () => {
  const logged: string[] = [];
  const { deps } = fakeDeps({
    orchestrate: async () => { throw new Error("password=hunter2"); },
    log: (m) => logged.push(m),
  });
  const t = await answer("hello", "web:abc123", deps);
  assert.equal(t.reply, ERROR_REPLY);
  assert.equal(t.intent, "error");
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(t), /hunter2/);
});

test("input cleaning", () => {
  assert.equal(cleanUserId("web:k3j9x2ab"), "web:k3j9x2ab");
  assert.equal(cleanUserId("whatsapp:+15551234567"), "web:local"); // can't act as a WhatsApp user
  assert.equal(cleanUserId("../../etc"), "web:local");
  assert.equal(cleanUserId(42), "web:local");
  assert.equal(cleanMessage("  hi \n there "), "hi there");
  assert.equal(cleanMessage(""), null);
  assert.equal(cleanMessage("x".repeat(1001)), null);
  assert.equal(findApprovalCode("Reply SEND AB2C to send"), "AB2C");
  assert.equal(findApprovalCode("Reply SEND ABIO"), null); // I and O are never used in codes
});

// ---------- HTTP ----------

async function withServer(deps: PipelineDeps, fn: (base: string) => Promise<void>) {
  const handle = createHandler(deps, PUBLIC);
  const server = http.createServer((req, res) => { handle(req, res); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await fn(base); } finally { server.close(); }
}

const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

test("serves the page and its files", async () => {
  await withServer(fakeDeps().deps, async (base) => {
    for (const [p, type] of [["/", "text/html"], ["/app.js", "text/javascript"], ["/styles.css", "text/css"]]) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get("content-type") ?? "", new RegExp(type));
      assert.match(r.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    }
    const logo = await fetch(base + "/logo.png");
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get("content-type"), "image/png");
    assert.deepEqual([...new Uint8Array(await logo.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]); // a real PNG
    assert.equal((await fetch(base + "/../.env")).status, 404);
    assert.equal((await fetch(base + "/server.ts")).status, 404);
  });
});

test("POST /api/chat answers", async () => {
  await withServer(fakeDeps().deps, async (base) => {
    const r = await post(base, { message: "Find homes in Pasadena and are prices rising?", userId: "web:abc123" }, { Origin: base });
    assert.equal(r.status, 200);
    const t = await r.json();
    assert.equal(t.intent, "mixed");
    assert.deepEqual(t.agents, ["propertySearchAgent", "marketStatsAgent"]);
  });
});

test("another website can't post to the chat", async () => {
  await withServer(fakeDeps().deps, async (base) => {
    assert.equal((await post(base, { message: "SEND K7QF" }, { Origin: "https://evil.example" })).status, 403);
    const form = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "SEND K7QF" });
    assert.equal(form.status, 415);
    assert.equal((await fetch(base + "/api/chat")).status, 405);
  });
});

test("bad bodies are rejected", async () => {
  await withServer(fakeDeps().deps, async (base) => {
    assert.equal((await post(base, { message: "" })).status, 400);
    const broken = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    assert.equal(broken.status, 400);
  });
});

test("origin check", () => {
  assert.equal(isAllowedOrigin(undefined, "127.0.0.1:3000"), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:3000", "127.0.0.1:3000"), true);
  assert.equal(isAllowedOrigin("http://localhost:3000", "localhost:3000"), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:4000", "127.0.0.1:3000"), false);
  assert.equal(isAllowedOrigin("null", "127.0.0.1:3000"), false);
});