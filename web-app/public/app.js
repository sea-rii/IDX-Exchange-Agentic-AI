// IDX Assistant web chat (handbook Week 12). Plain browser JavaScript, no build step.
// Talks to POST /api/chat on the local server (web-app/scripts/server.ts).

// The handbook's 5-minute demo flow. Clicking one fills the message box so you can edit it first.
const DEMO_STEPS = [
  { label: "Mixed-intent query", text: "Find me affordable homes in Pasadena and tell me whether prices are rising." },
  { label: "Multi-turn refinement", text: "with a pool" },
  { label: "Semantic search", text: "Show me homes in Irvine with an open floor plan and a big backyard" },
  { label: "Similar listings", text: "More like the second one" },
  { label: "RAG knowledge question", text: "What is a list-to-close ratio?" },
  { label: "Email draft + approval", text: "Send the weekly market report for Pasadena to name@example.com" },
];

const EXAMPLES = [
  { kind: "Search", cls: "a-search", text: "3 bedroom condos in Irvine under $1.2M" },
  { kind: "Market", cls: "a-market", text: "Are prices rising in Pasadena?" },
  { kind: "Knowledge", cls: "a-rag", text: "What does DOM mean?" },
  { kind: "Mixed", cls: "a-recommend", text: "Find condos in Irvine and what does HOA mean?" },
];

const SECTION_TITLES = ["LISTINGS", "SIMILAR LISTINGS", "MARKET", "DEFINITIONS", "EMAIL DRAFT"];

const AGENT_CLASS = {
  propertySearchAgent: "a-search",
  marketStatsAgent: "a-market",
  recommendationAgent: "a-recommend",
  ragAgent: "a-rag",
  emailAgent: "a-email",
  emailDraftAgent: "a-email",
};

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const input = $("input");
const sendBtn = $("send");
let busy = false;

// ---------- Session id (one per browser tab history; "New chat" makes a new one) ----------

function newUserId() {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return "web:" + Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

let memoryId = null;
function getUserId() {
  try {
    let id = localStorage.getItem("idx-web-user");
    if (!id) { id = newUserId(); localStorage.setItem("idx-web-user", id); }
    return id;
  } catch {
    return (memoryId ??= newUserId());
  }
}
function resetUserId() {
  memoryId = newUserId();
  try { localStorage.setItem("idx-web-user", memoryId); } catch { /* storage blocked */ }
}

// ---------- Rendering ----------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Adds one line of text, turning *bold* (WhatsApp style) and links into elements.
// Everything goes in as text nodes, never as HTML.
function appendInline(parent, line) {
  const pattern = /(\*[^*\n]+\*)|(https?:\/\/[^\s<>"')]+)/g;
  let last = 0;
  for (const m of line.matchAll(pattern)) {
    if (m.index > last) parent.append(line.slice(last, m.index));
    if (m[1]) {
      parent.append(el("strong", null, m[1].slice(1, -1)));
    } else {
      const a = el("a", null, m[2]);
      a.href = m[2];
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      parent.append(a);
    }
    last = m.index + m[0].length;
  }
  if (last < line.length) parent.append(line.slice(last));
}

function renderReply(text) {
  const frag = document.createDocumentFragment();
  let block = null;
  for (const line of text.split("\n")) {
    if (SECTION_TITLES.includes(line.trim())) {
      frag.append(el("div", "section-head", line.trim()));
      block = null;
      continue;
    }
    if (!block) {
      if (!line.trim()) continue; // skip blank lines right after a heading
      block = el("div", "block");
      frag.append(block);
    } else {
      block.append("\n");
    }
    appendInline(block, line);
  }
  return frag;
}

function routeStrip(turn) {
  const strip = el("div", "route");
  strip.append(el("span", "intent", turn.intent));
  turn.agents.forEach((name, i) => {
    if (i > 0) strip.append(el("span", "parallel", "∥"));
    const chip = el("span", "chip");
    chip.append(el("span", "dot " + (AGENT_CLASS[name] ?? "")), name);
    strip.append(chip);
  });
  if (turn.parallel) strip.append(el("span", "parallel", "ran in parallel"));
  strip.append(el("span", "ms", `· ${(turn.ms / 1000).toFixed(1)}s`));
  return strip;
}

function approvalCard(code) {
  const card = el("div", "approval");
  const info = el("div", "approval-text");
  info.append(el("strong", null, `Draft ${code} is waiting for your approval`));
  info.append(el("span", null, "Nothing has been sent. Sending posts “SEND " + code + "” from this chat."));
  const actions = el("div", "approval-actions");
  const cancel = el("button", "btn", "Cancel draft");
  const send = el("button", "btn primary", "Send email");
  cancel.type = send.type = "button";
  const disable = () => { cancel.disabled = send.disabled = true; };
  send.addEventListener("click", () => { disable(); submit("SEND " + code); });
  cancel.addEventListener("click", () => { disable(); submit("CANCEL " + code); });
  actions.append(cancel, send);
  card.append(info, actions);
  return card;
}

function addUser(text) {
  const msg = el("div", "msg user");
  msg.append(el("div", "bubble", text));
  messagesEl.append(msg);
  scrollDown();
}

function addBot(turn) {
  const msg = el("div", "msg bot" + (turn.intent === "error" ? " error" : ""));
  if (turn.intent !== "error" && turn.agents.length) msg.append(routeStrip(turn));
  const bubble = el("div", "bubble");
  bubble.append(renderReply(turn.reply));
  if (turn.approvalCode) bubble.append(approvalCard(turn.approvalCode));
  msg.append(bubble);
  messagesEl.append(msg);
  scrollDown();
}

function addTyping() {
  const msg = el("div", "msg bot");
  const bubble = el("div", "bubble");
  const t = el("div", "typing");
  t.append(el("i"), el("i"), el("i"), el("span", null, "Routing to agents…"));
  bubble.append(t);
  msg.append(bubble);
  messagesEl.append(msg);
  scrollDown();
  return msg;
}

function scrollDown() { messagesEl.scrollTop = messagesEl.scrollHeight; }

// ---------- Sending ----------

async function submit(text) {
  text = text.trim();
  if (!text || busy) return;
  busy = true;
  sendBtn.disabled = true;
  $("empty")?.remove();
  addUser(text);
  const typing = addTyping();
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, userId: getUserId() }),
    });
    const data = await res.json().catch(() => ({}));
    typing.remove();
    if (!res.ok) addBot({ reply: data.error ?? "Something went wrong.", intent: "error", agents: [] });
    else addBot(data);
    setStatus(true);
  } catch {
    typing.remove();
    addBot({ reply: "I can't reach the server. Is `node web-app/scripts/server.ts` still running?", intent: "error", agents: [] });
    setStatus(false);
  } finally {
    busy = false;
    sendBtn.disabled = false;
    input.focus();
  }
}

function fill(text) {
  input.value = text;
  autosize();
  input.focus();
  // Put the cursor on the placeholder email so it is easy to replace.
  const at = text.indexOf("name@example.com");
  if (at >= 0) input.setSelectionRange(at, at + "name@example.com".length);
}

function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
}

// ---------- Status ----------

function setStatus(ok) {
  $("status").className = "status " + (ok ? "ok" : "down");
  $("status-text").textContent = ok ? "Connected" : "Server offline";
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    setStatus(res.ok);
  } catch {
    setStatus(false);
  }
}

// ---------- Setup ----------

function buildSidebar() {
  const list = $("demo-list");
  DEMO_STEPS.forEach((step, i) => {
    const li = el("li");
    const btn = el("button");
    btn.type = "button";
    const body = el("span");
    body.append(el("span", "demo-label", step.label), el("span", "demo-text", step.text));
    btn.append(el("span", "demo-num", String(i + 1)), body);
    btn.addEventListener("click", () => fill(step.text));
    li.append(btn);
    list.append(li);
  });
}

function buildExamples() {
  const box = $("examples");
  if (!box) return;
  for (const ex of EXAMPLES) {
    const btn = el("button");
    btn.type = "button";
    const kind = el("span", "ex-kind");
    kind.append(el("span", "dot " + ex.cls), " " + ex.kind);
    btn.append(kind, ex.text);
    btn.addEventListener("click", () => submit(ex.text));
    box.append(btn);
  }
}

function resetChat() {
  resetUserId();
  messagesEl.replaceChildren();
  const empty = el("div", "empty");
  empty.id = "empty";
  empty.append(
    el("h2", null, "What are you looking for?"),
    el("p", null, "Search homes, check market trends, find similar listings, look up MLS terms, or draft a client email."),
  );
  const examples = el("div", "examples");
  examples.id = "examples";
  empty.append(examples);
  messagesEl.append(empty);
  buildExamples();
  input.value = "";
  autosize();
  input.focus();
}

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value;
  input.value = "";
  autosize();
  submit(text);
});

input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
});
input.addEventListener("input", autosize);
$("new-chat").addEventListener("click", resetChat);

buildSidebar();
buildExamples();
checkHealth();
input.focus();