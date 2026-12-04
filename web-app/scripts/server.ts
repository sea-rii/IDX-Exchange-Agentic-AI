// Web chat for the IDX Multi-Agent Real Estate Assistant (handbook Week 12).
//
// Start:  node web-app/scripts/server.ts
//         node web-app/scripts/server.ts --port 4000
//         node web-app/scripts/server.ts --no-llm   (rules-only routing, no OpenAI call for routing)
// Then open http://127.0.0.1:3000 in your browser. Press Ctrl+C to stop it.
//
// It runs the same pipeline as WhatsApp (email agent first, then the Week 9 orchestrator),
// so it doesn't need the OpenClaw gateway. OpenAI is still used where the agents use it
// (RAG answers, semantic search, and routing messages no rule matches).
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { orchestrate } from "../../orchestrator/scripts/orchestrate.ts";
import { AGENT_LABELS } from "../../orchestrator/scripts/agents.ts";
import { buildOrchestratorDeps, closePool } from "../../whatsapp-assistant/scripts/deps.ts";
import { buildEmailAgentDeps } from "../../email-agent/scripts/deps.ts";
import { handleEmailMessage } from "../../email-agent/scripts/handler.ts";
import { safeLog } from "../../email-agent/scripts/guardrails.ts";
import { createHandler } from "./app.ts";
import type { PipelineDeps } from "./pipeline.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST = "127.0.0.1"; // this computer only

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "3000" },
    "no-llm": { type: "boolean", default: false },
  },
});

const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Use a port number like --port 3000");
  process.exit(1);
}

// Same session folder as WhatsApp and the Week 4 skill.
const { deps: orchestratorDeps, store } = buildOrchestratorDeps({ noLlm: values["no-llm"] });
const emailDeps = buildEmailAgentDeps(store);

const deps: PipelineDeps = {
  email: (text, userId) => handleEmailMessage(text, userId, emailDeps),
  orchestrate: (text, userId) => orchestrate(text, userId, orchestratorDeps),
  agentLabels: AGENT_LABELS,
  log: (message, err) => safeLog(message, err), // passwords and API keys are never printed
};

const handle = createHandler(deps, path.join(HERE, "..", "public"));

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    safeLog("Web server error:", err);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Server error." }));
  });
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") console.error(`Port ${port} is already in use. Try --port ${port + 1}`);
  else safeLog("Web server error:", err);
  process.exit(1);
});

server.listen(port, HOST, () => {
  console.log(`IDX Assistant web chat: http://${HOST}:${port}`);
  console.log("Press Ctrl+C to stop.");
});

async function shutdown() {
  server.close();
  try { await Promise.resolve(closePool()); } catch { /* already closed */ }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);