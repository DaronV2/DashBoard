#!/usr/bin/env bash
set -Eeuo pipefail

APP_USER=dashboard
APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_NAME=orbit.service
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}"
SUDOERS_FILE=/etc/sudoers.d/orbit-deploy
NODE_BIN=/usr/bin/node

fail() {
  printf 'Erreur : %s\n' "$1" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage:
  sudo bash deploy/deploy.sh install   Installer Docker si nécessaire, systemd et sudoers
  ./deploy/deploy.sh deploy            Mettre à jour le code et redémarrer Orbit
EOF
}

check_checkout() {
  [[ -f "$APP_DIR/start.js" && -f "$APP_DIR/package.json" ]] || fail "exécute le script depuis le dépôt DashBoard."
  [[ "$APP_DIR" == "/home/dashboard/DashBoard" ]] || fail "le déploiement attend le dépôt dans /home/dashboard/DashBoard."
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    [[ "$EUID" -eq 0 ]] || fail "Docker est absent; relance la commande install avec root."
    command -v apt-get >/dev/null 2>&1 || fail "installation automatique de Docker prise en charge uniquement sur Debian/Ubuntu."
    . /etc/os-release
    case "${ID:-}" in
      debian|ubuntu) ;;
      *) fail "distribution non prise en charge pour installer Docker automatiquement: ${ID:-inconnue}." ;;
    esac
    [[ -n "${VERSION_CODENAME:-}" ]] || fail "VERSION_CODENAME introuvable dans /etc/os-release."

    apt-get update
    apt-get install -y ca-certificates curl
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' \
      "$(dpkg --print-architecture)" "$ID" "$VERSION_CODENAME" \
      > /etc/apt/sources.list.d/docker.list
    apt-get update
    apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi

  if ! docker compose version >/dev/null 2>&1; then
    [[ "$EUID" -eq 0 ]] || fail "Docker Compose v2 manque; lance install comme root."
    apt-get update
    apt-get install -y docker-compose-plugin || fail "installation de docker-compose-plugin impossible."
  fi
  systemctl enable --now docker.service
  if ! getent group docker >/dev/null; then
    groupadd --system docker
  fi
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 indisponible; installe docker-compose-plugin."
}

check_node() {
  [[ -x "$NODE_BIN" ]] || fail "Node.js doit être installé dans /usr/bin/node."
  local version major
  version="$("$NODE_BIN" --version)"
  major="${version#v}"
  major="${major%%.*}"
  [[ "$major" =~ ^[0-9]+$ ]] && (( major >= 18 )) || fail "Node.js 18+ requis, version trouvée: $version."
}

wait_for_app() {
  local attempt
  printf 'Attente d’Orbit et de l’API PDF Studio…\n'
  for attempt in {1..180}; do
    if curl --fail --silent --max-time 4 http://127.0.0.1:3000/auth/status >/dev/null &&
      docker compose --env-file "$APP_DIR/pdf-studio/.env" -f "$APP_DIR/pdf-studio/compose.yaml" \
        exec -T api python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8000/healthz", timeout=3)' \
        >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  journalctl -u "$SERVICE_NAME" -n 80 --no-pager >&2 || true
  fail "PDF Studio ne répond pas après six minutes; consulte les journaux ci-dessus."
}

install_deployment() {
  [[ "$EUID" -eq 0 ]] || fail "la commande install doit être exécutée comme root."
  check_checkout
  getent passwd "$APP_USER" >/dev/null || fail "crée d'abord le compte Linux $APP_USER."
  for command_name in apt-get getent groupadd install runuser systemctl systemd-analyze visudo; do
    command -v "$command_name" >/dev/null 2>&1 || fail "commande requise introuvable: $command_name."
  done
  visudo -c >/dev/null || fail "corrige les fichiers sudoers existants avant l’installation."
  if ! command -v curl >/dev/null 2>&1; then
    apt-get update
    apt-get install -y ca-certificates curl
  fi
  check_node
  ensure_docker
  getent group "$APP_USER" >/dev/null || fail "le groupe Linux $APP_USER est absent."
  getent group docker >/dev/null || fail "le groupe docker est absent après l'installation de Docker."
  runuser -u "$APP_USER" -- test -w "$APP_DIR" || fail "$APP_DIR doit être accessible en écriture au compte $APP_USER."

  local unit_tmp sudoers_tmp
  unit_tmp="$(mktemp /tmp/orbit.XXXXXX.service)"
  sudoers_tmp="$(mktemp /tmp/orbit-deploy.XXXXXX)"
  trap 'rm -f "$unit_tmp" "$sudoers_tmp"' RETURN

  cat >"$unit_tmp" <<EOF
[Unit]
Description=Orbit dashboard and PDF Studio
Wants=network-online.target
Requires=docker.service
After=network-online.target docker.service

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
SupplementaryGroups=docker
WorkingDirectory=$APP_DIR
Environment=HOST=127.0.0.1
Environment=PORT=3000
Environment=NODE_ENV=production
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
EnvironmentFile=-/etc/orbit/orbit.env
ExecStart=$NODE_BIN $APP_DIR/start.js
Restart=on-failure
RestartSec=5s
KillMode=mixed
KillSignal=SIGTERM
TimeoutStopSec=60s

[Install]
WantedBy=multi-user.target
EOF

  systemd-analyze verify "$unit_tmp"
  printf '%s\n' "$APP_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart $SERVICE_NAME, /usr/bin/systemctl --no-pager --full status $SERVICE_NAME" >"$sudoers_tmp"
  chmod 0440 "$sudoers_tmp"
  visudo -cf "$sudoers_tmp"

  if [[ -e "$SERVICE_FILE" && ! -e "${SERVICE_FILE}.backup" ]]; then
    cp -a "$SERVICE_FILE" "${SERVICE_FILE}.backup"
    printf 'Ancienne unité sauvegardée dans %s.backup\n' "$SERVICE_FILE"
  fi
  if [[ -e "$SUDOERS_FILE" && ! -e "${SUDOERS_FILE}.backup" ]]; then
    cp -a "$SUDOERS_FILE" "${SUDOERS_FILE}.backup"
    printf 'Ancienne règle sudoers sauvegardée dans %s.backup\n' "$SUDOERS_FILE"
  fi

  install -o root -g root -m 0644 "$unit_tmp" "$SERVICE_FILE"
  install -o root -g root -m 0440 "$sudoers_tmp" "$SUDOERS_FILE"
  visudo -c
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME"
  systemctl restart "$SERVICE_NAME"
  wait_for_app
  systemctl --no-pager --full status "$SERVICE_NAME"
  printf 'Installation terminée. Orbit écoute uniquement sur 127.0.0.1:3000.\n'
}

deploy_update() {
  [[ "$EUID" -ne 0 ]] || fail "lance deploy comme $APP_USER, pas comme root."
  [[ "$(id -un)" == "$APP_USER" ]] || fail "connecte-toi comme $APP_USER pour déployer."
  check_checkout
  for command_name in git sudo systemctl curl; do
    command -v "$command_name" >/dev/null 2>&1 || fail "commande requise introuvable: $command_name."
  done
  git -C "$APP_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "dossier non suivi par Git: $APP_DIR."

  if [[ -n "$(git -C "$APP_DIR" status --porcelain --untracked-files=normal)" ]]; then
    git -C "$APP_DIR" status --short >&2
    fail "le dépôt contient des changements locaux; sauvegarde-les avant de déployer."
  fi

  printf 'Mise à jour du dépôt dans %s…\n' "$APP_DIR"
  git -C "$APP_DIR" pull --ff-only
  sudo -n systemctl restart "$SERVICE_NAME" || fail "sudoers doit autoriser sans mot de passe systemctl restart $SERVICE_NAME."
  wait_for_app
  sudo -n systemctl --no-pager --full status "$SERVICE_NAME" || fail "sudoers doit autoriser sans mot de passe systemctl status $SERVICE_NAME."
  printf 'Déploiement terminé.\n'
}

case "${1:-}" in
  install) install_deployment ;;
  deploy) deploy_update ;;
  -h|--help|help|'') usage ;;
  *) usage >&2; exit 2 ;;
esac
