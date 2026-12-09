#!/usr/bin/env bash
set -Eeuo pipefail

app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
service_name="${ORBIT_SERVICE_NAME:-orbit@$(id -un).service}"

fail() {
  printf 'Redéploiement annulé : %s\n' "$1" >&2
  exit 1
}

if [[ "$EUID" -eq 0 ]]; then
  fail "lance ce script avec le compte de l’application, sans sudo devant le script."
fi

for command_name in git sudo systemctl curl; do
  command -v "$command_name" >/dev/null 2>&1 || fail "commande requise introuvable : $command_name"
done

git -C "$app_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "le dossier $app_dir n’est pas un dépôt Git."

if [[ -n "$(git -C "$app_dir" status --porcelain --untracked-files=normal)" ]]; then
  git -C "$app_dir" status --short >&2
  fail "le dépôt contient des changements locaux; sauvegarde-les ou nettoie-les avant le déploiement."
fi

printf 'Mise à jour du dépôt dans %s…\n' "$app_dir"
git -C "$app_dir" pull --ff-only

printf 'Redémarrage de %s…\n' "$service_name"
sudo systemctl restart "$service_name"

printf 'Attente de la réponse HTTP sur 127.0.0.1:3000…\n'
curl --fail --silent --show-error --retry 120 --retry-connrefused --retry-delay 2 --max-time 5 \
  http://127.0.0.1:3000/ >/dev/null

sudo systemctl --no-pager --full status "$service_name"
printf 'Redéploiement terminé. Tailscale Serve conserve son URL HTTPS privée.\n'
