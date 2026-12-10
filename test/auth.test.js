const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const { after, before, test } = require("node:test");

const projectDir = path.resolve(__dirname, "..");
let serverProcess;
let baseUrl;
let processOutput = "";

before(async () => {
  const portServer = net.createServer();
  await new Promise((resolve, reject) => {
    portServer.once("error", reject);
    portServer.listen(0, "127.0.0.1", resolve);
  });
  const { port } = portServer.address();
  await new Promise((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));

  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ["server.js"], {
    cwd: projectDir,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      NODE_ENV: "production",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
      GOOGLE_REDIRECT_URI: "https://orbit.example.test/auth/callback",
      GOOGLE_ALLOWED_EMAILS: "owner@example.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProcess.stdout.setEncoding("utf8").on("data", (chunk) => { processOutput += chunk; });
  serverProcess.stderr.setEncoding("utf8").on("data", (chunk) => { processOutput += chunk; });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error(`Orbit n'a pas démarré : ${processOutput}`);
    try {
      const response = await fetch(`${baseUrl}/auth/status`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error(`Orbit n'a pas répondu à temps : ${processOutput}`);
});

after(async () => {
  if (!serverProcess || serverProcess.exitCode !== null) return;
  serverProcess.kill("SIGTERM");
  await new Promise((resolve) => serverProcess.once("exit", resolve));
});

test("Google auth protects the app and creates a PKCE login request", async () => {
  const root = await fetch(baseUrl, { redirect: "manual" });
  assert.equal(root.status, 303);
  assert.equal(root.headers.get("location"), "/login");
  assert.equal(root.headers.get("cache-control"), "no-store");

  const api = await fetch(`${baseUrl}/api/apps`);
  assert.equal(api.status, 401);
  assert.deepEqual(await api.json(), { error: "Connexion requise." });

  const pdf = await fetch(`${baseUrl}/pdf/`);
  assert.equal(pdf.status, 401);

  const imageEditor = await fetch(`${baseUrl}/image-editor/`);
  assert.equal(imageEditor.status, 401);

  const loginPage = await fetch(`${baseUrl}/login`);
  assert.equal(loginPage.status, 200);
  const loginHtml = await loginPage.text();
  assert.match(loginHtml, /id="root"/);
  const bundlePath = loginHtml.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(bundlePath, "Le bundle React de l'interface doit être chargé.");
  const bundle = await fetch(new URL(bundlePath, baseUrl));
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get("content-type"), /javascript/);
  assert.match(await bundle.text(), /Continuer avec Google/);
  assert.equal((await fetch(`${baseUrl}/login.css`)).status, 200);
  assert.match((await fetch(`${baseUrl}/styles.css`)).headers.get("content-type"), /text\/css/);
  assert.equal((await fetch(`${baseUrl}/icons/icon-192.png`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/app.js`, { redirect: "manual" })).status, 303);

  const status = await fetch(`${baseUrl}/auth/status`).then((response) => response.json());
  assert.deepEqual(status, { enabled: true, configured: true, user: null });

  const login = await fetch(`${baseUrl}/auth/login`, { redirect: "manual" });
  assert.equal(login.status, 303);
  const authorizationUrl = new URL(login.headers.get("location"));
  assert.equal(authorizationUrl.origin, "https://accounts.google.com");
  assert.equal(authorizationUrl.searchParams.get("client_id"), "test-client-id");
  assert.equal(authorizationUrl.searchParams.get("redirect_uri"), "https://orbit.example.test/auth/callback");
  assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authorizationUrl.searchParams.get("code_challenge"));
  assert.ok(authorizationUrl.searchParams.get("state"));

  const oauthCookie = login.headers.get("set-cookie");
  assert.ok(oauthCookie);
  assert.match(oauthCookie, /HttpOnly/);
  assert.match(oauthCookie, /Secure/);
  assert.match(oauthCookie, /SameSite=Lax/);
  assert.equal((await fetch(`${baseUrl}/auth/not-a-route`)).status, 404);

  const invalidCallback = await fetch(`${baseUrl}/auth/callback?state=invalid&code=fake`, {
    headers: { Cookie: "orbit_oauth_state=invalid" },
  });
  assert.equal(invalidCallback.status, 400);
});

test("production stays locked when Google authentication is not configured", async () => {
  const portServer = net.createServer();
  await new Promise((resolve, reject) => {
    portServer.once("error", reject);
    portServer.listen(0, "127.0.0.1", resolve);
  });
  const { port } = portServer.address();
  await new Promise((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));

  const child = spawn(process.execPath, ["server.js"], {
    cwd: projectDir,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      NODE_ENV: "production",
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
      GOOGLE_REDIRECT_URI: "",
      GOOGLE_ALLOWED_EMAILS: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
  const url = `http://127.0.0.1:${port}`;

  try {
    const deadline = Date.now() + 5000;
    let status;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Orbit n'a pas démarré : ${errors}`);
      try {
        status = await fetch(`${url}/auth/status`);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.ok(status, `Orbit n'a pas répondu : ${errors}`);
    assert.deepEqual(await status.json(), { enabled: true, configured: false, user: null });
    assert.equal((await fetch(url, { redirect: "manual" })).headers.get("location"), "/login");
    assert.equal((await fetch(`${url}/auth/login`, { redirect: "manual" })).status, 503);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  }
});
