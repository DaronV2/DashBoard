const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");

const children = new Map();
let shuttingDown = false;

function stopChildren(signal = "SIGTERM") {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children.values()) {
    if (!child.killed) child.kill(signal);
  }
}

function startService(name, args) {
  const child = spawn(process.execPath, args, { cwd: __dirname, stdio: "inherit" });
  children.set(name, child);
  child.on("error", (error) => {
    console.error(`${name} n'a pas pu démarrer : ${error.message}`);
    if (name === "Orbit") stopChildren();
  });
  child.on("exit", (code, signal) => {
    children.delete(name);
    if (shuttingDown) return;
    if (name === "Orbit") {
      console.error(`Orbit s'est arrêté (${signal || code}).`);
      stopChildren();
    } else if (code !== 0) {
      console.error("PDF Studio est indisponible. Vérifie que Docker est actif et que ton utilisateur peut accéder à /var/run/docker.sock, puis relance npm start.");
    }
  });
}

process.on("SIGINT", () => stopChildren("SIGINT"));
process.on("SIGTERM", () => stopChildren("SIGTERM"));

function start() {
  startService("Orbit", [path.join(__dirname, "server.js")]);
  startService("PDF Studio", [path.join(__dirname, "pdf-studio", "start.js")]);
}

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 3000;
const portCheck = net.createServer();

portCheck.once("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Le port ${port} est déjà utilisé. Arrête l'ancienne instance avant de relancer npm start.`);
  } else {
    console.error(`Impossible de vérifier le port ${port} : ${error.message}`);
  }
  process.exitCode = 1;
});

portCheck.listen(port, host, () => {
  portCheck.close((error) => {
    if (error) {
      console.error(`Impossible de libérer le port ${port} après vérification : ${error.message}`);
      process.exitCode = 1;
      return;
    }
    start();
  });
});