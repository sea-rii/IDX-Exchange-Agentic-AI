// HTTP routes for the web chat (handbook Week 12). Uses only node:http, no extra packages.
//
//   GET  /            the chat page (public/index.html)
//   GET  /app.js      page script
//   GET  /styles.css  page styles
//   GET  /logo.png    IDX Exchange logo
//   GET  /api/health  {"ok": true}
//   POST /api/chat    {"message": "...", "userId": "web:abc123"} -> ChatTurn (see pipeline.ts)
//
// Safety:
// - server.ts listens on 127.0.0.1 only, so nobody else on the network can open it.
// - POST /api/chat needs Content-Type: application/json and, when the browser sends one, an
//   Origin of this same server. That stops another website from posting "SEND K7QF" to it.
// - Only the files above are served. No file paths come from the URL.
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { answer, cleanMessage, cleanUserId, MAX_MESSAGE_LENGTH, type PipelineDeps } from "./pipeline.ts";

const MAX_BODY_BYTES = 16 * 1024;

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/logo.png": { file: "logo.png", type: "image/png" },
  "/favicon.ico": { file: "logo.png", type: "image/png" },
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:",
};

function send(res: ServerResponse, status: number, body: string | Buffer, type: string): void {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...SECURITY_HEADERS });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  send(res, status, JSON.stringify(data), "application/json; charset=utf-8");
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Same-origin check. Browsers send Origin on POST; curl and tests usually don't.
export function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  if (!host) return false;
  try {
    const o = new URL(origin);
    return o.host === host && (o.hostname === "127.0.0.1" || o.hostname === "localhost");
  } catch {
    return false;
  }
}

export function createHandler(deps: PipelineDeps, publicDir: string) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && STATIC_FILES[url.pathname]) {
      const { file, type } = STATIC_FILES[url.pathname];
      try {
        const body = fs.readFileSync(path.join(publicDir, file));
        return send(res, 200, type.startsWith("image/") ? body : body.toString("utf8"), type);
      } catch {
        return send(res, 404, "Not found", "text/plain; charset=utf-8");
      }
    }

    if (req.method === "GET" && url.pathname === "/api/health") return sendJson(res, 200, { ok: true });

    if (url.pathname === "/api/chat") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
      if (!isAllowedOrigin(req.headers.origin, req.headers.host)) return sendJson(res, 403, { error: "Forbidden." });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return sendJson(res, 415, { error: "Send JSON." });
      }

      let body: { message?: unknown; userId?: unknown };
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return sendJson(res, 400, { error: "That request couldn't be read." });
      }
      const text = cleanMessage(body?.message);
      if (!text) return sendJson(res, 400, { error: `Type a message (up to ${MAX_MESSAGE_LENGTH} characters).` });

      const turn = await answer(text, cleanUserId(body?.userId), deps);
      return sendJson(res, 200, turn);
    }

    return send(res, 404, "Not found", "text/plain; charset=utf-8");
  };
}