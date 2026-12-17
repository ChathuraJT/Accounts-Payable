// Local dashboard on http://localhost:3000. Secrets stay here and never reach the page.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { readEnv } from "./lib/env.mjs";
import { startLogin, finishLogin } from "./lib/oauth.mjs";
import { ZohoBooks, allPayables } from "./lib/zoho.mjs";

const PORT = 3000;
const ORIGIN = `http://localhost:${PORT}`;
const CACHE_MS = 15 * 60_000; // protects the Zoho daily API limit
const FILES = {
  "/": ["index.html", "text/html"],
  "/app.css": ["app.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
};

let cache = null; // { at, data }
let loading = null; // shared by simultaneous requests

function getPayables(force) {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  loading ??= ZohoBooks.fromEnv(readEnv())
    .then((zoho) => allPayables(zoho, readEnv().ZOHO_ORG_ID))
    .then((data) => {
      // For "Open in Zoho Books" links, in the same region as the account.
      data.booksUrl = readEnv().ZOHO_ACCOUNTS_URL.replace("://accounts.", "://books.");
      cache = { at: Date.now(), data };
      return data;
    })
    .finally(() => { loading = null; });
  return loading;
}

async function handle(req, res) {
  const send = (status, type, body) =>
    res.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" }).end(body);

  // Only this computer's own pages may talk to the server.
  if (req.headers.host !== `localhost:${PORT}`) return send(403, "text/plain", `Open ${ORIGIN}`);
  const url = new URL(req.url, ORIGIN);
  const route = `${req.method} ${url.pathname}`;

  if (req.method === "GET" && Object.hasOwn(FILES, url.pathname)) {
    const [file, type] = FILES[url.pathname];
    return send(200, type, readFileSync(new URL(`public/${file}`, import.meta.url)));
  }
  if (route === "GET /login" || route === "GET /callback") {
    let to = "/";
    try {
      if (url.pathname === "/login") to = startLogin();
      else {
        await finishLogin(url.searchParams);
        cache = null;
      }
    } catch (e) {
      to = `/?error=${encodeURIComponent(e.message)}`;
    }
    return res.writeHead(303, { Location: to, "Cache-Control": "no-store" }).end();
  }
  if (route === "GET /api/payables") {
    if (!readEnv().ZOHO_REFRESH_TOKEN) return send(401, "application/json", JSON.stringify({ error: "Not signed in" }));
    try {
      const data = await getPayables(url.searchParams.has("refresh"));
      return send(200, "application/json", JSON.stringify(data));
    } catch (e) {
      return send(502, "application/json", JSON.stringify({ error: e.message }));
    }
  }
  return send(404, "text/plain", "Not found");
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end("Server error");
  });
});
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use.` : e.message);
  process.exit(1);
});
server.listen(PORT, "localhost", () => console.log(`Dashboard: ${ORIGIN}`));
