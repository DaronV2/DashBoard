const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns").promises;
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { createAccountApps } = require("./account-apps");
const {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} = require("node:crypto");

function loadEnvironmentFile() {
  const filePath = path.join(__dirname, ".env");
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) throw new Error(`Ligne ${index + 1} invalide dans .env.`);

    let value = match[2].trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      if (!value.endsWith(quote)) throw new Error(`Valeur non terminée à la ligne ${index + 1} de .env.`);
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

loadEnvironmentFile();

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PUBLIC_DIR = path.join(__dirname, "public");
const DIST_DIR = path.join(__dirname, "dist");
const MAX_APPS = 100;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PLANTS_BODY_BYTES = 12_000_000;
const MAX_FAVICON_BYTES = 128 * 1024;
const MAX_REDIRECTS = 4;
const VERCEL_TOKEN = process.env.VERCEL_TOKEN || "";
const VERCEL_TEAM_ID = process.env.VERCEL_TEAM_ID || "";
const PDF_STUDIO_ORIGIN = process.env.PDF_STUDIO_ORIGIN || "http://127.0.0.1:3001";
const IMAGE_EDITOR_ORIGIN = process.env.IMAGE_EDITOR_ORIGIN || "http://127.0.0.1:4173";
const GOOGLE_AUTH_KEYS = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "GOOGLE_ALLOWED_EMAILS"];
const GOOGLE_AUTH_ENABLED = process.env.NODE_ENV === "production" ||
  GOOGLE_AUTH_KEYS.some((key) => Boolean(process.env[key]));
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || "";
const GOOGLE_ALLOWED_EMAILS = new Set(
  (process.env.GOOGLE_ALLOWED_EMAILS || "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean),
);
const GOOGLE_DATA_OWNER_EMAIL = (process.env.GOOGLE_DATA_OWNER_EMAIL || GOOGLE_ALLOWED_EMAILS.values().next().value || "").trim().toLowerCase();
const GOOGLE_AUTH_CONFIGURED = Boolean(
  GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GOOGLE_REDIRECT_URI && GOOGLE_ALLOWED_EMAILS.size,
);
const SESSION_COOKIE = "__Host-orbit_session";
const OAUTH_STATE_COOKIE = "orbit_oauth_state";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const OAUTH_TTL_MS = 10 * 60 * 1000;
const sessions = new Map();
const oauthRequests = new Map();
const accountApps = createAccountApps(DATA_DIR, GOOGLE_DATA_OWNER_EMAIL);

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function getCookies(request) {
  const cookies = new Map();
  for (const part of (request.headers.cookie || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0) cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

function appendCookie(response, cookie) {
  const current = response.getHeader("Set-Cookie");
  response.setHeader("Set-Cookie", current ? [...[].concat(current), cookie] : cookie);
}

function clearCookie(response, name, path = "/") {
  appendCookie(response, `${name}=; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}

function redirect(response, location) {
  response.writeHead(303, { Location: location, "Cache-Control": "no-store" });
  response.end();
}

function sessionFor(request) {
  const token = getCookies(request).get(SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = createHash("sha256").update(token).digest("base64url");
  const session = sessions.get(tokenHash);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(tokenHash);
    return null;
  }
  return { tokenHash, ...session };
}

function pruneAuthState() {
  const now = Date.now();
  for (const [state, request] of oauthRequests) {
    if (request.expiresAt <= now) oauthRequests.delete(state);
  }
  for (const [tokenHash, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(tokenHash);
  }
}

function validOAuthConfiguration() {
  if (!GOOGLE_AUTH_CONFIGURED) return false;
  try {
    const redirectUrl = new URL(GOOGLE_REDIRECT_URI);
    return redirectUrl.pathname === "/auth/callback" && !redirectUrl.search && !redirectUrl.hash &&
      !redirectUrl.username && !redirectUrl.password &&
      (redirectUrl.protocol === "https:" ||
        (process.env.NODE_ENV !== "production" && redirectUrl.hostname === "localhost"));
  } catch {
    return false;
  }
}

async function beginGoogleLogin(response) {
  if (!validOAuthConfiguration()) {
    response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Connexion Google non configurée. Consulte la documentation de déploiement.");
    return;
  }

  pruneAuthState();
  if (oauthRequests.size >= 1000) {
    response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Trop de tentatives de connexion. Réessaie dans quelques minutes.");
    return;
  }

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  oauthRequests.set(state, { verifier, expiresAt: Date.now() + OAUTH_TTL_MS });
  appendCookie(response, `${OAUTH_STATE_COOKIE}=${state}; Path=/auth/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);

  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.search = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  redirect(response, authorizationUrl.toString());
}

async function completeGoogleLogin(request, response, url) {
  const state = url.searchParams.get("state") || "";
  const cookieState = getCookies(request).get(OAUTH_STATE_COOKIE) || "";
  const pending = oauthRequests.get(state);
  clearCookie(response, OAUTH_STATE_COOKIE, "/auth/callback");
  if (!state || !cookieState || state.length !== cookieState.length ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(cookieState)) || !pending ||
      pending.expiresAt <= Date.now()) {
    oauthRequests.delete(state);
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Connexion expirée ou invalide. Recommence la connexion.");
    return;
  }
  oauthRequests.delete(state);

  if (url.searchParams.has("error")) return redirect(response, "/login?error=cancelled");
  const code = url.searchParams.get("code");
  if (!code || code.length > 4096) {
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Google n’a pas retourné de code de connexion valide.");
    return;
  }

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: GOOGLE_REDIRECT_URI,
      grant_type: "authorization_code",
      code_verifier: pending.verifier,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const tokenPayload = await tokenResponse.json();
  if (!tokenResponse.ok || typeof tokenPayload.access_token !== "string" ||
      typeof tokenPayload.token_type !== "string" || tokenPayload.token_type.toLowerCase() !== "bearer") {
    console.error("Échec de l’échange du code OAuth Google :", tokenPayload.error || tokenResponse.status);
    response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("La connexion Google a échoué. Réessaie plus tard.");
    return;
  }

  const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tokenPayload.access_token}` },
    signal: AbortSignal.timeout(10000),
  });
  const profile = await profileResponse.json();
  if (!profileResponse.ok || typeof profile.email !== "string" ||
      profile.email_verified !== true || typeof profile.sub !== "string") {
    response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Google n’a pas pu vérifier l’adresse du compte. Réessaie plus tard.");
    return;
  }

  const email = profile.email.trim().toLowerCase();
  if (!GOOGLE_ALLOWED_EMAILS.has(email)) {
    console.warn("Connexion Google refusée pour un compte non autorisé.");
    return redirect(response, "/login?error=not_allowed");
  }

  pruneAuthState();
  if (sessions.size >= 1000) {
    response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("Trop de sessions actives. Réessaie dans quelques minutes.");
    return;
  }
  const sessionToken = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(createHash("sha256").update(sessionToken).digest("base64url"), {
    user: {
      email,
      name: typeof profile.name === "string" && profile.name.trim()
        ? profile.name.trim().slice(0, 100)
        : email,
      sub: profile.sub,
    },
    expiresAt,
  });
  appendCookie(response, `${SESSION_COOKIE}=${sessionToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`);
  redirect(response, "/");
}

function handleAuthRoute(request, response, url) {
  if (request.method === "GET" && url.pathname === "/auth/status") {
    const session = sessionFor(request);
    return sendJson(response, 200, {
      enabled: GOOGLE_AUTH_ENABLED,
      configured: !GOOGLE_AUTH_ENABLED || validOAuthConfiguration(),
      user: session?.user || null,
    });
  }

  if (request.method === "GET" && url.pathname === "/auth/login") {
    if (!GOOGLE_AUTH_ENABLED) return redirect(response, "/");
    return beginGoogleLogin(response);
  }

  if (request.method === "GET" && url.pathname === "/auth/callback") {
    if (!GOOGLE_AUTH_ENABLED || !validOAuthConfiguration()) return redirect(response, "/login?error=not_configured");
    return completeGoogleLogin(request, response, url);
  }

  if (request.method === "GET" && url.pathname === "/auth/logout") {
    const session = sessionFor(request);
    if (session) sessions.delete(session.tokenHash);
    clearCookie(response, SESSION_COOKIE);
    return redirect(response, GOOGLE_AUTH_ENABLED ? "/login" : "/");
  }
  return sendJson(response, 404, { error: "Route d'authentification introuvable." });
}

function proxyPdfStudio(request, response, url) {
  const origin = new URL(PDF_STUDIO_ORIGIN);
  const upstreamUrl = new URL(`${url.pathname}${url.search}`, origin);
  const transport = origin.protocol === "https:" ? https : http;
  const upstreamRequest = transport.request(upstreamUrl, {
    method: request.method,
    headers: {
      ...request.headers,
      host: origin.host,
      "x-forwarded-host": request.headers.host || origin.host,
      "x-forwarded-proto": "http",
    },
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode || 502, {
      ...upstreamResponse.headers,
      ...(GOOGLE_AUTH_ENABLED ? { "Cache-Control": "no-store" } : {}),
    });
    upstreamResponse.pipe(response);
  });

  upstreamRequest.setTimeout(30000, () => upstreamRequest.destroy(new Error("PDF Studio ne répond pas.")));
  upstreamRequest.on("error", () => {
    if (!response.headersSent) {
      sendJson(response, 502, { error: "PDF Studio est indisponible. Démarre la stack PDF avec npm run pdf." });
    } else {
      response.destroy();
    }
  });
  request.pipe(upstreamRequest);
}

function proxyImageEditor(request, response, url) {
  const origin = new URL(IMAGE_EDITOR_ORIGIN);
  const editorPath = url.pathname.replace(/^\/image-editor(?:\/|$)/, "");
  const upstreamUrl = new URL(`/${editorPath}${url.search}`, origin);
  const transport = origin.protocol === "https:" ? https : http;
  const upstreamRequest = transport.request(upstreamUrl, {
    method: request.method,
    headers: {
      ...request.headers,
      host: origin.host,
      "x-forwarded-host": request.headers.host || origin.host,
      "x-forwarded-proto": "http",
    },
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode || 502, {
      ...upstreamResponse.headers,
      ...(GOOGLE_AUTH_ENABLED ? { "Cache-Control": "no-store" } : {}),
    });
    upstreamResponse.pipe(response);
  });

  upstreamRequest.setTimeout(30000, () => upstreamRequest.destroy(new Error("L’éditeur d’images ne répond pas.")));
  upstreamRequest.on("error", () => {
    if (!response.headersSent) {
      sendJson(response, 502, { error: "L’éditeur d’images est indisponible." });
    } else {
      response.destroy();
    }
  });
  request.pipe(upstreamRequest);
}

function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > maxBytes) {
        reject(Object.assign(new Error("Requête trop volumineuse."), { status: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(Object.assign(new Error("Corps JSON invalide."), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function isBlockedAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return normalized === "::" || normalized === "::1" ||
      normalized.startsWith("fc") || normalized.startsWith("fd") ||
      normalized.startsWith("fe8") || normalized.startsWith("fe9") ||
      normalized.startsWith("fea") || normalized.startsWith("feb") ||
      normalized.startsWith("::ffff:127.") || normalized.startsWith("::ffff:10.") ||
      normalized.startsWith("::ffff:192.168.");
  }
  return true;
}

async function validatePublicUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("URL invalide.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Seules les URL HTTP et HTTPS sont acceptées.");
  }
  if (url.username || url.password) throw new Error("Les identifiants dans l'URL ne sont pas acceptés.");

  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("Seules les adresses publiques peuvent être surveillées.");
  }
  const addresses = net.isIP(hostname)
    ? [{ address: hostname }]
    : await dns.lookup(hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new Error("Seules les adresses publiques peuvent être surveillées.");
  }
  return url;
}

function requestOnce(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(url, { method: "GET", timeout: timeoutMs }, (response) => {
      response.resume();
      resolve(response);
    });
    request.on("timeout", () => request.destroy(new Error("Délai de réponse dépassé.")));
    request.on("error", reject);
    request.end();
  });
}

async function checkUrl(value) {
  const startedAt = Date.now();
  let url = await validatePublicUrl(value);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await requestOnce(url, 8000);
    const location = response.headers.location;
    if (response.statusCode >= 300 && response.statusCode < 400 && location) {
      if (redirects === MAX_REDIRECTS) throw new Error("Trop de redirections.");
      url = await validatePublicUrl(new URL(location, url).toString());
      continue;
    }

    return {
      status: response.statusCode >= 200 && response.statusCode < 400 ? "online" : "error",
      code: response.statusCode,
      latency: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
      error: null,
    };
  }
  throw new Error("Trop de redirections.");
}

function requestFaviconOnce(url) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(url, { method: "GET", timeout: 8000 }, (response) => {
      const location = response.headers.location;
      if (response.statusCode >= 300 && response.statusCode < 400 && location) {
        response.destroy();
        resolve({ location });
        return;
      }

      const contentType = String(response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      const extensions = {
        "image/avif": "avif",
        "image/gif": "gif",
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
        "image/x-icon": "ico",
        "image/vnd.microsoft.icon": "ico",
      };
      const extension = extensions[contentType];
      const contentLength = Number(response.headers["content-length"]);
      if (response.statusCode < 200 || response.statusCode >= 300 || !extension ||
          (Number.isFinite(contentLength) && contentLength > MAX_FAVICON_BYTES)) {
        response.destroy();
        resolve(null);
        return;
      }

      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_FAVICON_BYTES) {
          response.destroy(new Error("La favicon dépasse la taille maximale."));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ extension, body: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Délai de téléchargement de la favicon dépassé.")));
    request.on("error", reject);
    request.end();
  });
}

async function fetchFavicon(app, faviconsDir) {
  let url = new URL("/favicon.ico", app.url);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    url = await validatePublicUrl(url.toString());
    const favicon = await requestFaviconOnce(url);
    if (favicon?.location) {
      if (redirects === MAX_REDIRECTS) throw new Error("Trop de redirections pour la favicon.");
      url = new URL(favicon.location, url);
      continue;
    }
    if (!favicon) return;

    fs.mkdirSync(faviconsDir, { recursive: true });
    fs.writeFileSync(path.join(faviconsDir, `${app.id}.${favicon.extension}`), favicon.body);
    app.favicon = `/favicons/${app.id}.${favicon.extension}`;
    return;
  }
  throw new Error("Trop de redirections pour la favicon.");
}

async function checkApp(app) {
  const [httpCheck, vercelCheck] = await Promise.all([
    (async () => {
      try {
        return await checkUrl(new URL(app.healthPath || "/", app.url).toString());
      } catch (error) {
        return {
          status: "offline",
          code: null,
          latency: null,
          checkedAt: new Date().toISOString(),
          error: error.message || "Vérification impossible.",
        };
      }
    })(),
    app.vercelProjectId ? checkVercelDeployment(app.vercelProjectId) : Promise.resolve(null),
  ]);
  app.check = httpCheck;
  app.vercel = vercelCheck;
}

async function checkAndSaveApps(user, appsToCheck) {
  await Promise.all(appsToCheck.map(checkApp));
  const { storage, apps } = accountApps.load(user);
  const checkedApps = new Map(appsToCheck.map((app) => [app.id, app]));
  for (const app of apps) {
    const checked = checkedApps.get(app.id);
    if (!checked || checked.url !== app.url || checked.healthPath !== app.healthPath ||
        checked.vercelProjectId !== app.vercelProjectId) continue;
    app.check = checked.check;
    app.vercel = checked.vercel;
  }
  accountApps.save(storage, apps);
  return apps;
}

async function checkVercelDeployment(projectId) {
  if (!VERCEL_TOKEN) {
    return {
      status: "unconfigured",
      message: "Configure VERCEL_TOKEN sur le serveur.",
    };
  }

  const endpoint = new URL("https://api.vercel.com/v7/deployments");
  endpoint.searchParams.set("projectId", projectId);
  endpoint.searchParams.set("target", "production");
  endpoint.searchParams.set("from", "0");
  endpoint.searchParams.set("until", String(Date.now()));
  endpoint.searchParams.set("limit", "1");
  if (VERCEL_TEAM_ID) endpoint.searchParams.set("teamId", VERCEL_TEAM_ID);

  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${VERCEL_TOKEN}` },
      signal: AbortSignal.timeout(10000),
    });
    const payload = await response.json();
    if (!response.ok) {
      const messages = {
        401: "Jeton Vercel invalide ou expiré.",
        403: "Le jeton Vercel n'a pas accès à ce projet.",
        404: "Projet Vercel introuvable.",
        429: "Limite de requêtes Vercel atteinte.",
      };
      return {
        status: "api_error",
        message: messages[response.status] || `L'API Vercel a répondu HTTP ${response.status}.`,
      };
    }

    const deployment = payload.deployments?.[0];
    if (!deployment) {
      return { status: "none", message: "Aucun déploiement de production trouvé." };
    }

    const state = String(deployment.readyState || deployment.state || "UNKNOWN").toUpperCase();
    const deploymentUrl = typeof deployment.url === "string" && /^[a-z0-9.-]+\.vercel\.app$/i.test(deployment.url)
      ? `https://${deployment.url}`
      : null;
    let inspectorUrl = null;
    if (typeof deployment.inspectorUrl === "string") {
      try {
        const parsedInspectorUrl = new URL(deployment.inspectorUrl);
        if (parsedInspectorUrl.protocol === "https:" && parsedInspectorUrl.hostname === "vercel.com") {
          inspectorUrl = parsedInspectorUrl.toString();
        }
      } catch {
        inspectorUrl = null;
      }
    }

    return {
      status: ["READY", "BUILDING", "INITIALIZING", "QUEUED", "ERROR", "CANCELED", "BLOCKED"].includes(state)
        ? state
        : "UNKNOWN",
      createdAt: Number(deployment.createdAt || deployment.created) || null,
      deploymentUrl,
      inspectorUrl,
      message: null,
    };
  } catch (error) {
    return {
      status: "api_error",
      message: error.name === "TimeoutError" ? "Délai de réponse de l'API Vercel dépassé." : "API Vercel temporairement inaccessible.",
    };
  }
}

function validateAppInput(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  const healthPath = typeof body.healthPath === "string" ? body.healthPath.trim() : "/";
  if (!name || name.length > 60) throw new Error("Le nom doit contenir entre 1 et 60 caractères.");
  if (!rawUrl || rawUrl.length > 2048) throw new Error("Saisissez une URL valide.");
  if (!healthPath.startsWith("/") || healthPath.startsWith("//")) {
    throw new Error("Le chemin de vérification doit commencer par /.");
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Saisissez une URL valide.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Seules les URL HTTP et HTTPS sont acceptées.");
  }
  if (url.username || url.password) throw new Error("Les identifiants dans l'URL ne sont pas acceptés.");
  const vercelProjectId = typeof body.vercelProjectId === "string" ? body.vercelProjectId.trim() : "";
  if (vercelProjectId.length > 200) throw new Error("L'identifiant du projet Vercel est trop long.");
  return { name, url: url.toString().replace(/\/$/, ""), healthPath, vercelProjectId };
}

async function handleApi(request, response, url, user) {
  const { storage, apps } = accountApps.load(user);

  if (request.method === "GET" && url.pathname === "/api/plants") {
    const { plants } = accountApps.loadPlants(user);
    return sendJson(response, 200, { plants });
  }

  if (request.method === "PUT" && url.pathname === "/api/plants") {
    const body = await readJsonBody(request, MAX_PLANTS_BODY_BYTES);
    if (!Array.isArray(body.plants) || body.plants.length > 100) {
      throw new Error("La liste des plantes doit contenir au maximum 100 éléments.");
    }
    const allowedIcons = new Set(["philodendron", "begonia", "pothos", "cactus"]);
    const plants = body.plants.map((plant) => {
      if (!plant || typeof plant !== "object") throw new Error("Une plante est invalide.");
      const name = typeof plant.name === "string" ? plant.name.trim() : "";
      if (!name || name.length > 60) throw new Error("Le nom doit contenir entre 1 et 60 caractères.");
      if (typeof plant.id !== "string" || !/^[a-f0-9-]{36}$/i.test(plant.id)) throw new Error("Identifiant de plante invalide.");
      if (!allowedIcons.has(plant.icon)) throw new Error("Icône de plante invalide.");
      if (!Number.isInteger(plant.frequencyDays) || plant.frequencyDays < 1 || plant.frequencyDays > 365) {
        throw new Error("La fréquence d’arrosage doit être comprise entre 1 et 365 jours.");
      }
      for (const field of ["createdAt", "nextWateringAt"]) {
        if (typeof plant[field] !== "string" || !Number.isFinite(Date.parse(plant[field]))) {
          throw new Error("Date d’arrosage invalide.");
        }
      }
      if (plant.lastWateredAt != null && (typeof plant.lastWateredAt !== "string" || !Number.isFinite(Date.parse(plant.lastWateredAt)))) {
        throw new Error("Date du dernier arrosage invalide.");
      }
      const photoDataUrl = plant.photoDataUrl || null;
      if (photoDataUrl != null && (typeof photoDataUrl !== "string" || photoDataUrl.length > 800_000 || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(photoDataUrl))) {
        throw new Error("La photo doit être une image JPG, PNG ou WebP valide.");
      }
      return {
        id: plant.id,
        name,
        icon: plant.icon,
        frequencyDays: plant.frequencyDays,
        createdAt: plant.createdAt,
        lastWateredAt: plant.lastWateredAt || null,
        nextWateringAt: plant.nextWateringAt,
        photoDataUrl,
      };
    });
    const plantStorage = accountApps.getStorage(user);
    accountApps.savePlants(plantStorage, plants);
    return sendJson(response, 200, { plants });
  }

  if (request.method === "GET" && url.pathname === "/api/apps") {
    return sendJson(response, 200, { apps, vercelConfigured: Boolean(VERCEL_TOKEN) });
  }

  if (request.method === "POST" && url.pathname === "/api/apps") {
    const body = await readJsonBody(request);
    const values = validateAppInput(body);
    await validatePublicUrl(values.url);
    if (apps.length >= MAX_APPS) return sendJson(response, 400, { error: "Limite de 100 applications atteinte." });
    const app = {
      id: randomUUID(),
      ...values,
      addedAt: new Date().toISOString(),
      check: null,
    };
    try {
      await fetchFavicon(app, storage.faviconsDir);
    } catch (error) {
      console.warn(`Impossible de récupérer la favicon de ${app.url} :`, error.message);
    }
    apps.push(app);
    accountApps.save(storage, apps);
    void checkAndSaveApps(user, [app])
      .catch((error) => console.error("Échec de sauvegarde du statut :", error));
    return sendJson(response, 201, { app, vercelConfigured: Boolean(VERCEL_TOKEN) });
  }

  if (request.method === "POST" && url.pathname === "/api/check") {
    const checkedApps = await checkAndSaveApps(user, apps);
    return sendJson(response, 200, { apps: checkedApps, vercelConfigured: Boolean(VERCEL_TOKEN) });
  }

  const updateMatch = url.pathname.match(/^\/api\/apps\/([a-f0-9-]+)$/i);
  if (request.method === "PATCH" && updateMatch) {
    const app = apps.find((item) => item.id === updateMatch[1]);
    if (!app) return sendJson(response, 404, { error: "Application introuvable." });
    const body = await readJsonBody(request);
    if (typeof body.vercelProjectId !== "string" || body.vercelProjectId.trim().length > 200) {
      throw new Error("Identifiant de projet Vercel invalide.");
    }
    app.vercelProjectId = body.vercelProjectId.trim();
    app.vercel = null;
    accountApps.save(storage, apps);
    void checkAndSaveApps(user, [app])
      .catch((error) => console.error("Échec de sauvegarde du statut :", error));
    return sendJson(response, 200, { app, vercelConfigured: Boolean(VERCEL_TOKEN) });
  }

  const deleteMatch = url.pathname.match(/^\/api\/apps\/([a-f0-9-]+)$/i);
  if (request.method === "DELETE" && deleteMatch) {
    const index = apps.findIndex((app) => app.id === deleteMatch[1]);
    if (index === -1) return sendJson(response, 404, { error: "Application introuvable." });
    const [app] = apps.splice(index, 1);
    for (const extension of ["avif", "gif", "ico", "jpg", "png", "webp"]) {
      const faviconPath = path.join(storage.faviconsDir, `${app.id}.${extension}`);
      if (fs.existsSync(faviconPath)) fs.unlinkSync(faviconPath);
    }
    accountApps.save(storage, apps);
    return sendJson(response, 200, { ok: true });
  }

  return sendJson(response, 404, { error: "Route introuvable." });
}

function serveStatic(response, pathname, user) {
  const faviconMatch = pathname.match(/^\/favicons\/([a-f0-9-]+)\.(avif|gif|ico|jpg|png|webp)$/i);
  if (faviconMatch) {
    const faviconId = faviconMatch[1].toLowerCase();
    const extension = faviconMatch[2].toLowerCase();
    const extensions = {
      avif: "image/avif",
      gif: "image/gif",
      ico: "image/x-icon",
      jpg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
    };
    const { faviconsDir } = accountApps.getStorage(user);
    const filePath = path.join(faviconsDir, `${faviconId}.${extension}`);
    if (!fs.existsSync(filePath)) {
      response.writeHead(404);
      return response.end("Introuvable");
    }
    response.writeHead(200, {
      "Content-Type": extensions[extension],
      "Cache-Control": GOOGLE_AUTH_ENABLED ? "no-store" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    return fs.createReadStream(filePath).pipe(response);
  }

  const files = {
    "/": ["index.html", "text/html; charset=utf-8", DIST_DIR],
    "/index.html": ["index.html", "text/html; charset=utf-8", DIST_DIR],
    "/login": ["index.html", "text/html; charset=utf-8", DIST_DIR],
    "/login.html": ["index.html", "text/html; charset=utf-8", DIST_DIR],
    "/login.css": ["login.css", "text/css; charset=utf-8"],
    "/styles.css": ["styles.css", "text/css; charset=utf-8"],
    "/orbit-shell.css": ["orbit-shell.css", "text/css; charset=utf-8"],
    "/orbit-sidebar.js": ["orbit-sidebar.js", "text/javascript; charset=utf-8"],
    "/orbit-sidebar.css": ["orbit-sidebar.css", "text/css; charset=utf-8"],
    "/dot-art.png": ["dot-art.png", "image/png"],
    "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json; charset=utf-8"],
    "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
    "/icons/icon-192.png": ["icons/icon-192.png", "image/png"],
    "/icons/icon-512.png": ["icons/icon-512.png", "image/png"],
    "/icons/apple-touch-icon.png": ["icons/apple-touch-icon.png", "image/png"],
    "/icons/plants/philodendron.png": ["icons/plants/philodendron.png", "image/png"],
    "/icons/plants/begonia.png": ["icons/plants/begonia.png", "image/png"],
    "/icons/plants/pothos.png": ["icons/plants/pothos.png", "image/png"],
    "/icons/plants/cactus.png": ["icons/plants/cactus.png", "image/png"],
  };
  const assetMatch = pathname.match(/^\/assets\/([A-Za-z0-9._-]+\.(?:js|css))$/);
  if (assetMatch) {
    const assetName = assetMatch[1];
    const filePath = path.join(DIST_DIR, "assets", assetName);
    if (!fs.existsSync(filePath)) {
      response.writeHead(404);
      return response.end("Introuvable");
    }
    response.writeHead(200, {
      "Content-Type": assetName.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
      "Cache-Control": GOOGLE_AUTH_ENABLED ? "no-store" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
    });
    return fs.createReadStream(filePath).pipe(response);
  }
  const file = files[pathname];
  if (!file) {
    response.writeHead(404);
    return response.end("Introuvable");
  }
  response.writeHead(200, {
    "Content-Type": file[1],
    "Cache-Control": GOOGLE_AUTH_ENABLED
      ? "no-store"
      : pathname.startsWith("/icons/") ? "public, max-age=31536000, immutable" : "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    ...(pathname === "/sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
  });
  const filePath = path.join(file[2] || PUBLIC_DIR, file[0]);
  if (!fs.existsSync(filePath)) {
    response.writeHead(503, { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" });
    return response.end("Interface Orbit indisponible : exécute npm run build.");
  }
  fs.createReadStream(filePath).pipe(response);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const user = GOOGLE_AUTH_ENABLED ? sessionFor(request)?.user || null : null;
    if (url.pathname === "/auth/status" || url.pathname.startsWith("/auth/")) {
      await handleAuthRoute(request, response, url);
    } else if (GOOGLE_AUTH_ENABLED && url.pathname === "/login" && user) {
      redirect(response, "/");
    } else if (GOOGLE_AUTH_ENABLED && !user) {
      if (url.pathname.startsWith("/api/") || url.pathname === "/pdf" || url.pathname.startsWith("/pdf/") ||
          url.pathname === "/image-editor" || url.pathname.startsWith("/image-editor/")) {
        return sendJson(response, 401, { error: "Connexion requise." });
      }
      if (url.pathname === "/login" || url.pathname === "/login.css" || url.pathname === "/styles.css" ||
          url.pathname === "/manifest.webmanifest" || url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
        return serveStatic(response, url.pathname);
      }
      return redirect(response, "/login");
    } else if (GOOGLE_AUTH_ENABLED && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      let expectedOrigin;
      try {
        expectedOrigin = new URL(GOOGLE_REDIRECT_URI).origin;
      } catch {
        return sendJson(response, 503, { error: "Authentification non configurée." });
      }
      if (request.headers.origin !== expectedOrigin) {
        return sendJson(response, 403, { error: "Origine de requête refusée." });
      }
      if (url.pathname === "/pdf" || url.pathname.startsWith("/pdf/")) {
        proxyPdfStudio(request, response, url);
      } else if (url.pathname === "/image-editor" || url.pathname.startsWith("/image-editor/")) {
        proxyImageEditor(request, response, url);
      } else if (url.pathname.startsWith("/api/")) {
        await handleApi(request, response, url, user);
      } else {
        serveStatic(response, url.pathname, user);
      }
    } else if (url.pathname === "/pdf" || url.pathname.startsWith("/pdf/")) {
      proxyPdfStudio(request, response, url);
    } else if (url.pathname === "/image-editor" || url.pathname.startsWith("/image-editor/")) {
      proxyImageEditor(request, response, url);
    } else if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url, user);
    } else {
      serveStatic(response, url.pathname, user);
    }
  } catch (error) {
    if (!response.headersSent) {
      sendJson(response, error.status || 400, { error: error.message || "Une erreur est survenue." });
    }
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Le port ${PORT} est déjà utilisé. Arrête l'ancienne instance Orbit ou choisis un autre PORT.`);
  } else {
    console.error(`Impossible de démarrer Orbit : ${error.message}`);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`Dashboard disponible sur http://${HOST}:${PORT}`);
});
