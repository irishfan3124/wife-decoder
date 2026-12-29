// Serves the app to this computer only, and keeps ChatGPT sign-in details out of the browser.
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppError, ChatGPT } from "./chatgpt.js";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

async function readBody(req) {
  req.setEncoding("utf8");
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 100_000) throw new AppError("That's too long to translate. Try a shorter message.", { status: 413 });
  }
  let value;
  try {
    value = JSON.parse(body || "{}");
  } catch {
    // Handled below.
  }
  if (!value || typeof value !== "object") throw new AppError("Bad request", { status: 400 });
  return value;
}

export async function startServer({ port = 0, dataDir, auth, api }) {
  const chatgpt = await new ChatGPT({ dataDir, auth, api }).load();
  let origin;

  const routes = {
    "GET /api/status": () => ({ app: "wife-decoder", ...chatgpt.status() }),
    "POST /api/login": ({ account }) => ({ url: chatgpt.startLogin(`${origin}/auth/callback`, account) }),
    "POST /api/logout": async () => ({ revoked: await chatgpt.signOut(), ...chatgpt.status() }),
    "POST /api/translate": async ({ mode, fields }, signal) => {
      const valid =
        (mode === "soften" || mode === "decode") &&
        fields &&
        Object.values(fields).every((v) => typeof v === "string") &&
        (mode === "soften" ? fields.draft : fields.message)?.trim();
      if (!valid) throw new AppError("Bad request", { status: 400 });
      return chatgpt.translate(mode, fields, signal);
    },
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        "cache-control": "no-store",
        "content-security-policy": "frame-ancestors 'none'",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        ...headers,
      });
      res.end(body);
    };
    const json = (status, value) => send(status, JSON.stringify(value), { "content-type": "application/json" });

    try {
      // Other websites open in this browser must not be able to use the app:
      // refuse other host names (DNS rebinding) and requests sent from other pages.
      if (`http://${req.headers.host}` !== origin) return send(403, "Forbidden");
      if (req.method !== "GET" && req.headers.origin !== origin) return send(403, "Forbidden");

      const url = new URL(req.url, origin);
      if (req.method === "GET" && url.pathname === "/auth/callback") {
        const outcome = await chatgpt.finishLogin(url.searchParams).catch((error) => {
          console.error("Sign-in failed:", error.message);
          return "failed";
        });
        return send(303, "", { location: `/#${outcome}` });
      }

      const route = routes[`${req.method} ${url.pathname}`];
      if (route) {
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        const body = req.method === "POST" ? await readBody(req) : {};
        return json(200, await route(body, gone.signal));
      }

      if (req.method !== "GET") return send(404, "Not found");
      const file = path.join(DIST, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
      const type = TYPES[path.extname(file)];
      if (!file.startsWith(DIST) || !type) return send(404, "Not found");
      const content = await readFile(file).catch(() => null);
      return content ? send(200, content, { "content-type": type }) : send(404, "Not found");
    } catch (error) {
      if (error instanceof AppError) return json(error.status, { message: error.message, action: error.action });
      if (!res.destroyed) console.error(error);
      return json(500, { message: "Something went wrong. Try again." });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, close: () => new Promise((done) => (server.close(done), server.closeAllConnections())) };
}
