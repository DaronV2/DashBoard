#!/usr/bin/env bash
set -Eeuo pipefail

APP_USER=dashboard
APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_NAME=orbit.service
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}"
SUDOERS_FILE=/etc/sudoers.d/orbit-deploy
ORBIT_DATA_DIR=/var/lib/orbit/data

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S%z')" "$*"
}

fail() {
  log "ERREUR : $1" >&2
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
  [[ -f "$APP_DIR/Dockerfile" && -f "$APP_DIR/pdf-studio/compose.yaml" ]] || fail "exécute le script depuis le dépôt DashBoard."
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

ensure_compose_env() {
  local env_file="$APP_DIR/pdf-studio/.env"
  if [[ ! -e "$env_file" ]]; then
    local password
    password="$(openssl rand -hex 32)"
    install -o "$APP_USER" -g "$APP_USER" -m 0600 /dev/null "$env_file"
    printf 'POSTGRES_PASSWORD=%s\n' "$password" >"$env_file"
    unset password
    printf 'Secret PostgreSQL créé dans pdf-studio/.env.\n'
  else
    chown "$APP_USER:$APP_USER" "$env_file"
    chmod 0600 "$env_file"
  fi

  if ! grep -Eq '^POSTGRES_PASSWORD=.+$' "$env_file"; then
    fail "pdf-studio/.env doit contenir POSTGRES_PASSWORD non vide."
  fi
}

prepare_orbit_data() {
  install -d -o "$APP_USER" -g "$APP_USER" -m 0750 "$ORBIT_DATA_DIR"
  if [[ -f "$APP_DIR/data/apps.json" && ! -e "$ORBIT_DATA_DIR/apps.json" ]]; then
    install -o "$APP_USER" -g "$APP_USER" -m 0640 "$APP_DIR/data/apps.json" "$ORBIT_DATA_DIR/apps.json"
  fi
  if [[ -d "$APP_DIR/data/favicons" && ! -e "$ORBIT_DATA_DIR/favicons" ]]; then
    cp -a "$APP_DIR/data/favicons" "$ORBIT_DATA_DIR/favicons"
    chown -R "$APP_USER:$APP_USER" "$ORBIT_DATA_DIR/favicons"
  fi
  chown -R "$APP_USER:$APP_USER" "$ORBIT_DATA_DIR"
}

wait_for_app() {
  local attempt pdf_status orbit_status api_healthy editor_healthy
  local compose_file="$APP_DIR/pdf-studio/compose.yaml"
  local compose_args=(--env-file "$APP_DIR/pdf-studio/.env" -f "$compose_file")
  log "Vérification d'Orbit et de l'API PDF Studio (délai maximal : 6 min)."
  for attempt in {1..180}; do
    orbit_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 4 http://127.0.0.1:3000/auth/status || true)"
    pdf_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 4 http://127.0.0.1:3000/pdf || true)"
    api_healthy=0
    if docker compose "${compose_args[@]}" \
      exec -T api python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8000/healthz", timeout=3)' \
      >/dev/null 2>&1; then
      api_healthy=1
    fi
    editor_healthy=0
    if docker compose "${compose_args[@]}" \
      exec -T image-editor node -e 'fetch("http://127.0.0.1:4173/healthz").then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))' \
      >/dev/null 2>&1; then
      editor_healthy=1
    fi

    if [[ "$orbit_status" == "200" ]] &&
      [[ "$pdf_status" == "401" || "$pdf_status" =~ ^[23][0-9][0-9]$ ]] &&
      [[ "$api_healthy" == "1" ]] &&
      [[ "$editor_healthy" == "1" ]]; then
      log "Vérifications réussies : Orbit HTTP $orbit_status, PDF HTTP $pdf_status, API et éditeur image sains."
      return 0
    fi

    if (( attempt % 15 == 0 )); then
      log "Toujours en attente (essai $attempt/180) : Orbit HTTP ${orbit_status:-aucune réponse}, PDF HTTP ${pdf_status:-aucune réponse}, API $([[ "$api_healthy" == "1" ]] && printf saine || printf indisponible), éditeur image $([[ "$editor_healthy" == "1" ]] && printf sain || printf indisponible)."
    fi
    sleep 2
  done
  log "Vérification expirée. État Compose :" >&2
  docker compose "${compose_args[@]}" ps >&2 || true
  log "Derniers journaux des services :" >&2
  docker compose "${compose_args[@]}" logs --timestamps --tail=80 api web image-editor orbit >&2 || true
  fail "Orbit ou PDF Studio ne répond pas après six minutes; consulte les journaux ci-dessus."
}

install_deployment() {
  [[ "$EUID" -eq 0 ]] || fail "la commande install doit être exécutée comme root."
  check_checkout
  getent passwd "$APP_USER" >/dev/null || fail "crée d'abord le compte Linux $APP_USER."
  for command_name in apt-get getent groupadd install runuser systemctl systemd-analyze visudo openssl; do
    command -v "$command_name" >/dev/null 2>&1 || fail "commande requise introuvable: $command_name."
  done
  visudo -c >/dev/null || fail "corrige les fichiers sudoers existants avant l’installation."
  if ! command -v curl >/dev/null 2>&1; then
    apt-get update
    apt-get install -y ca-certificates curl
  fi
  ensure_docker
  getent group "$APP_USER" >/dev/null || fail "le groupe Linux $APP_USER est absent."
  getent group docker >/dev/null || fail "le groupe docker est absent après l'installation de Docker."
  runuser -u "$APP_USER" -- test -w "$APP_DIR" || fail "$APP_DIR doit être accessible en écriture au compte $APP_USER."
  ensure_compose_env
  prepare_orbit_data

  local orbit_uid orbit_gid
  orbit_uid="$(id -u "$APP_USER")"
  orbit_gid="$(id -g "$APP_USER")"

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
Type=oneshot
User=$APP_USER
Group=$APP_USER
SupplementaryGroups=docker
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=ORBIT_DATA_DIR=$ORBIT_DATA_DIR
Environment=ORBIT_UID=$orbit_uid
Environment=ORBIT_GID=$orbit_gid
EnvironmentFile=-/etc/orbit/orbit.env
ExecStart=/usr/bin/docker compose --env-file $APP_DIR/pdf-studio/.env -f $APP_DIR/pdf-studio/compose.yaml up -d --build --remove-orphans
ExecStop=/usr/bin/docker compose --env-file $APP_DIR/pdf-studio/.env -f $APP_DIR/pdf-studio/compose.yaml down
RemainAfterExit=yes
TimeoutStartSec=0
TimeoutStopSec=120s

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
  printf 'Installation terminée. Orbit et PDF Studio sont gérés par Docker Compose; Orbit reste lié à 127.0.0.1:3000.\n'
}

deploy_update() {
  log "Démarrage du déploiement."
  [[ "$EUID" -ne 0 ]] || fail "lance deploy comme $APP_USER, pas comme root."
  [[ "$(id -un)" == "$APP_USER" ]] || fail "connecte-toi comme $APP_USER pour déployer."
  check_checkout
  for command_name in date docker git sudo systemctl curl; do
    command -v "$command_name" >/dev/null 2>&1 || fail "commande requise introuvable: $command_name."
  done
  docker info >/dev/null 2>&1 || fail "impossible d'accéder au socket Docker; vérifie le groupe docker puis reconnecte ta session."
  git -C "$APP_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "dossier non suivi par Git: $APP_DIR."

  if [[ -n "$(git -C "$APP_DIR" status --porcelain --untracked-files=normal)" ]]; then
    git -C "$APP_DIR" status --short >&2
    fail "le dépôt contient des changements locaux; sauvegarde-les avant de déployer."
  fi

  log "Récupération du dépôt dans $APP_DIR."
  git -C "$APP_DIR" pull --ff-only
  log "Version déployée : $(git -C "$APP_DIR" log -1 --format='%h %s')."
  log "Redémarrage de $SERVICE_NAME."
  if ! sudo -n systemctl restart "$SERVICE_NAME"; then
    log "Échec du redémarrage de $SERVICE_NAME. État systemd :" >&2
    if ! sudo -n systemctl --no-pager --full status "$SERVICE_NAME"; then
      log "Impossible de récupérer le statut systemd avec la règle sudoers actuelle." >&2
    fi
    log "Derniers journaux Docker Compose :" >&2
    if ! docker compose --env-file "$APP_DIR/pdf-studio/.env" \
      -f "$APP_DIR/pdf-studio/compose.yaml" logs --tail=80 orbit api web image-editor; then
      log "Impossible de récupérer les journaux Compose." >&2
    fi
    fail "le redémarrage a échoué; le message ci-dessus indique la cause."
  fi
  wait_for_app
  sudo -n systemctl --no-pager --full status "$SERVICE_NAME" || fail "sudoers doit autoriser sans mot de passe systemctl status $SERVICE_NAME."
  log "Déploiement terminé avec succès."
}

case "${1:-}" in
  install) install_deployment ;;
  deploy) deploy_update ;;
  -h|--help|help|'') usage ;;
  *) usage >&2; exit 2 ;;
esac
