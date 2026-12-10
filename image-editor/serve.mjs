import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

const server = createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }

  const url = new URL(request.url || "/", "http://localhost");
  if (url.pathname === "/healthz") {
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname).replace(/^\/image-editor(?=\/|$)/, "") || "/";
  } catch {
    response.writeHead(400);
    response.end("Invalid URL");
    return;
  }

  const fileRequest = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  const requestedFile = path.resolve(distDir, `.${fileRequest}`);
  if (!requestedFile.startsWith(`${distDir}${path.sep}`)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  let filePath = requestedFile;
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    if (request.headers.accept?.includes("text/html")) filePath = path.join(distDir, "index.html");
    else {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
  }
  const extension = path.extname(filePath);
  response.writeHead(200, {
    "Content-Type": contentTypes[extension] || "application/octet-stream",
    "Cache-Control": extension === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
});

server.listen(4173, "0.0.0.0", () => {
  console.log("Orbit Image Editor disponible sur le port 4173.");
});
