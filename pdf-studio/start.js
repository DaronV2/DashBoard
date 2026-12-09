const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");

const projectDir = __dirname;
const appDir = path.resolve(projectDir, "..");
const envPath = path.join(projectDir, ".env");
const examplePath = path.join(projectDir, ".env.example");

function loadLocalEnvironment() {
  const localEnvPath = path.join(appDir, ".env");
  if (!fs.existsSync(localEnvPath)) return;

  const lines = fs.readFileSync(localEnvPath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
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

loadLocalEnvironment();

if (!fs.existsSync(envPath)) {
  const example = fs.readFileSync(examplePath, "utf8");
  const env = example.replace("generate-on-first-run", randomBytes(32).toString("base64url"));
  fs.writeFileSync(envPath, env, { mode: 0o600, flag: "wx" });
  console.log("Secret PostgreSQL local créé dans pdf-studio/.env (ignoré par Git).");
}

const compose = spawn("docker", [
  "compose",
  "--env-file", envPath,
  "-f", path.join(projectDir, "compose.yaml"),
  "up", "--build",
], {
  cwd: projectDir,
  stdio: "inherit",
});

compose.on("error", (error) => {
  console.error(`Impossible de démarrer Docker Compose : ${error.message}`);
  process.exitCode = 1;
});

compose.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});