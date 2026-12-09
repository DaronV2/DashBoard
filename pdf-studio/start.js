const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");

const projectDir = __dirname;
const envPath = path.join(projectDir, ".env");
const examplePath = path.join(projectDir, ".env.example");

if (!fs.existsSync(envPath)) {
  const example = fs.readFileSync(examplePath, "utf8");
  const env = example.replace("generate-on-first-run", randomBytes(32).toString("base64url"));
  fs.writeFileSync(envPath, env, { mode: 0o600, flag: "wx" });
  console.log("Secret PostgreSQL local créé dans pdf-studio/.env (ignoré par Git).");
}

const compose = spawn("docker", ["compose", "--env-file", envPath, "-f", path.join(projectDir, "compose.yaml"), "up", "--build"], {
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