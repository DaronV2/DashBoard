# Orbit — tableau de bord

Dashboard personnel pour regrouper des applications web et surveiller leur disponibilité HTTP.

## Démarrer

Prérequis : Node.js 18 ou plus récent. Docker Compose v2 est également requis pour PDF Studio.

```powershell
npm start
```

Cette commande démarre Orbit et PDF Studio ensemble. Ouvre [http://127.0.0.1:3000](http://127.0.0.1:3000) ; les applications ajoutées et leur dernier statut sont enregistrés dans `data/apps.json`. Sans Docker Compose, Orbit reste disponible et la page PDF affiche son état indisponible.

Ajoute l'URL publique de chaque application (par exemple une URL `*.vercel.app`). Orbit récupère sa favicon depuis `/favicon.ico` et l'enregistre localement avec les données de l'application ; si aucune favicon compatible n'est disponible, le tableau de bord affiche une initiale. Orbit vérifie le chemin indiqué toutes les minutes et affiche le code HTTP et le temps de réponse. Une réponse HTTP 4xx/5xx est signalée comme une erreur, tandis qu'une absence de réponse est signalée hors ligne. Pour lire aussi le dernier statut de déploiement Vercel, configure un jeton API sur le serveur puis ajoute l'identifiant ou le nom du projet dans la fiche de l'application.

### Activer le suivi Vercel

Crée un jeton personnel Vercel avec le minimum de droits nécessaires pour lire les projets et déploiements concernés. Ne le colle jamais dans l'interface web, le dépôt Git, ni ce fichier.

En local, ajoute-le dans le fichier `.env` à la racine du projet :

```env
VERCEL_TOKEN=ton_token_vercel
VERCEL_TEAM_ID=team_id_optionnel
```

Le fichier `.env` est ignoré par Git. Redémarre Orbit après l'avoir modifié. Sur Linux/systemd, crée plutôt un fichier accessible uniquement à root :

```bash
sudo install -d -m 700 /etc/orbit
sudo install -m 600 /dev/null /etc/orbit/orbit.env
sudoedit /etc/orbit/orbit.env
```

Dans l'éditeur, ajoute `VERCEL_TOKEN=...` avec ton jeton puis enregistre le fichier. Ne partage pas son contenu. Ajoute cette directive dans la section `[Service]` de `/etc/systemd/system/orbit.service` :

```ini
EnvironmentFile=-/etc/orbit/orbit.env
```

Puis recharge le service :

```bash
sudo systemctl daemon-reload
sudo systemctl restart orbit
```

Si le projet est dans une équipe Vercel et que le jeton ne sélectionne pas déjà cette équipe, ajoute également `VERCEL_TEAM_ID=team_...` dans le fichier d'environnement. Dans Orbit, ajoute ou modifie une application puis renseigne son ID ou son nom de projet Vercel. Orbit interroge `GET /v7/deployments` avec `target=production` et affiche son dernier état de déploiement. Le contrôle HTTP reste indépendant et mesure l'accessibilité du site.

Le serveur écoute uniquement sur l'interface locale par défaut. Pour changer le port, définis la variable d'environnement `PORT`.

## PDF Studio local

Orbit inclut un accès à PDF Studio, un atelier PDF privé basé sur Next.js 15, FastAPI, Python 3.12, pikepdf, LibreOffice headless et PostgreSQL. Il conserve les originaux, écrit chaque transformation dans une nouvelle version et n’envoie pas les fichiers à un fournisseur.

Le premier démarrage génère `pdf-studio/.env` avec un secret PostgreSQL aléatoire et le protège des commits. Depuis Orbit, choisis **PDF Studio** dans la navigation : l’interface apparaît sous `/pdf`, sur le même domaine et dans le même onglet. Les détails d’architecture, de stockage et de sauvegarde sont dans [pdf-studio/README.md](pdf-studio/README.md).

## Déployer sur un VPS avec Tailscale

Cette configuration sert Orbit et PDF Studio uniquement sur le VPS et via le tailnet. Orbit reste lié à `127.0.0.1:3000`; Tailscale Serve fournit l’accès HTTPS privé. Le port PDF `3001` reste lui aussi local et n’a pas besoin d’être publié.

Prérequis : un VPS Linux avec Node.js 18+, Docker Compose v2, Tailscale connecté au tailnet, et le dépôt dans `~/DashBoard`. Le compte Linux qui exécutera Orbit doit accéder au socket Docker. Vérifie que le groupe apparaît avec `id -nG`; si tu dois l’ajouter, le groupe `docker` équivaut pratiquement à un accès root et ne doit être accordé qu’à un compte de confiance :

```bash
sudo usermod -aG docker "$USER"
```

Déconnecte-toi puis reconnecte-toi après avoir changé les groupes. Vérifie aussi le chemin de Node avec `command -v node`. L’unité fournie suppose `/usr/bin/node` et `~/DashBoard`; adapte `ExecStart` et `WorkingDirectory` dans `deploy/orbit@.service` si ton VPS utilise d’autres chemins.

Depuis la racine du dépôt sur le VPS, installe et démarre l’unité systemd pour ton compte courant :

```bash
sudo install -m 644 deploy/orbit@.service /etc/systemd/system/orbit@.service
sudo systemctl daemon-reload
sudo systemctl enable --now "orbit@$(id -un).service"
sudo systemctl status "orbit@$(id -un).service" --no-pager
```

Les journaux sont consultables avec `sudo journalctl -u "orbit@$(id -un).service" -f`. Si tu utilises le suivi Vercel, ses secrets peuvent être placés dans `/etc/orbit/<compte>.env` avec des permissions `0600`; ne les mets pas dans le dépôt. Le secret PostgreSQL de PDF Studio est généré localement au premier démarrage.

Avant d’ajouter une règle, vérifie la configuration Serve existante. Active ensuite le proxy HTTPS privé vers Orbit :

```bash
sudo tailscale serve status
sudo tailscale serve --bg --https=443 http://127.0.0.1:3000
sudo tailscale serve status
```

Active MagicDNS et les certificats HTTPS dans l’administration du tailnet si nécessaire. L’URL affichée par `tailscale serve status` est accessible aux appareils autorisés du tailnet. N’utilise pas `tailscale funnel`, n’ouvre pas le port 3000 dans le pare-feu public et ne remplace pas `HOST=127.0.0.1` par `0.0.0.0`. Avec `--bg`, Tailscale Serve persiste après redémarrage.

Pour publier une mise à jour, connecte-toi au VPS avec le compte applicatif, place-toi dans le dépôt et lance le script. Il refuse un dépôt avec des changements locaux, récupère uniquement une mise à jour fast-forward, redémarre systemd puis attend qu’Orbit réponde en local :

```bash
cd ~/DashBoard
./deploy/redeploy.sh
```

Laisse `ORBIT_SERVICE_NAME` vide pour utiliser `orbit@<utilisateur>.service`. Si l’unité porte un autre nom, passe-le en variable, par exemple `ORBIT_SERVICE_NAME=orbit.service ./deploy/redeploy.sh`. N’exécute pas le script avec `sudo`.

## Installer Orbit comme une PWA

Orbit est installable depuis son URL HTTPS (par exemple l'adresse privée Tailscale Serve) ou depuis `localhost`. Dans le navigateur du téléphone, ouvre le site puis choisis **Ajouter à l'écran d'accueil** / **Installer l'application**. Sur iPhone, utilise **Partager → Sur l'écran d'accueil** dans Safari.

Le service worker met en cache uniquement la coque de l'application et ses icônes. Les données, les ajouts, suppressions et contrôles de disponibilité nécessitent une connexion au serveur ; les réponses de l'API ne sont jamais mises en cache. En cas de redéploiement, ferme puis rouvre l'application installée si une ancienne version de l'interface reste affichée.

Le manifeste, la page, les scripts et les styles sont servis avec revalidation pour que les versions installées récupèrent les mises à jour. Pour publier la PWA sur le VPS, pousse ces fichiers, récupère-les dans `~/DashBoard`, puis redémarre le service avec `sudo systemctl restart orbit`.
