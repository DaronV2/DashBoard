# Orbit — tableau de bord

Dashboard personnel pour regrouper des applications web et surveiller leur disponibilité HTTP.

## Démarrer

Prérequis : Node.js 20.19 ou plus récent et Docker Compose v2.

```powershell
npm start
```

Cette commande construit et démarre toute la stack Docker Compose : Orbit, PDF Studio et PostgreSQL. Ouvre [http://127.0.0.1:3000](http://127.0.0.1:3000). En production, les applications et leurs favicons sont séparés par compte Google dans `data/accounts/`; sans authentification, Orbit utilise `data/apps.json`. Les documents PDF sont enregistrés dans `pdf-studio/data/`.

Orbit est une interface React + TypeScript servie par le serveur Node existant. PDF Studio utilise déjà React/Next.js, et l’éditeur image utilise React + TypeScript + Canvas; les API et services Python/Node restent séparés de leurs interfaces.

Pour développer l’interface Orbit avec Vite, ouvre deux terminaux :

```bash
# Terminal 1 : API et serveur Orbit sur le port 3000
node server.js

# Terminal 2 : interface React avec rechargement à chaud sur le port 5173
npm run dev
```

Le serveur Vite relaie les routes d’API vers Orbit. `npm run build` compile le bundle React servi en production. `npm test` lance d’abord ce build, puis les tests du serveur.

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
sudo systemctl restart orbit.service
```

Dans l'éditeur, ajoute `VERCEL_TOKEN=...` avec ton jeton puis enregistre le fichier. Ne partage pas son contenu. L'unité systemd installée par le script charge déjà ce fichier; le redémarrage recrée le conteneur Orbit avec les nouvelles variables sans supprimer les données.

Si le projet est dans une équipe Vercel et que le jeton ne sélectionne pas déjà cette équipe, ajoute également `VERCEL_TEAM_ID=team_...` dans le fichier d'environnement. Dans Orbit, ajoute ou modifie une application puis renseigne son ID ou son nom de projet Vercel. Orbit interroge `GET /v7/deployments` avec `target=production` et affiche son dernier état de déploiement. Le contrôle HTTP reste indépendant et mesure l'accessibilité du site.

Le serveur écoute uniquement sur l'interface locale par défaut. Pour changer le port, définis la variable d'environnement `PORT`.

### Protéger l'accès avec Google

En production, Orbit refuse l'accès au tableau de bord, aux API et au proxy PDF Studio tant que la session Google n'est pas valide. Seules les adresses exactes de `GOOGLE_ALLOWED_EMAILS` peuvent se connecter. Les sessions durent huit heures; elles sont invalidées au redémarrage du service. En local, l'authentification est désactivée tant que les variables Google ne sont pas définies.

Dans Google Cloud Console, crée un client OAuth de type **Application Web**, configure l'écran de consentement et ajoute :

- Origine JavaScript autorisée : `https://orbit.louisnie.dev`
- URI de redirection autorisée : `https://orbit.louisnie.dev/auth/callback`

Si l'application OAuth est encore en mode test, ajoute aussi chaque compte autorisé à la liste des utilisateurs de test Google. Sur le VPS, prépare puis édite le fichier protégé `/etc/orbit/orbit.env` sans effacer les éventuels paramètres Vercel déjà présents :

```env
GOOGLE_CLIENT_ID=identifiant-client-google
GOOGLE_CLIENT_SECRET=secret-client-google
GOOGLE_REDIRECT_URI=https://orbit.louisnie.dev/auth/callback
GOOGLE_ALLOWED_EMAILS=mon-compte@gmail.com,autre-compte@example.com
GOOGLE_DATA_OWNER_EMAIL=mon-compte@gmail.com
```

Crée le dossier et le fichier si nécessaire, puis édite-le :

```bash
sudo install -d -o root -g root -m 700 /etc/orbit
sudo touch /etc/orbit/orbit.env
sudo chown root:root /etc/orbit/orbit.env
sudo chmod 600 /etc/orbit/orbit.env
sudoedit /etc/orbit/orbit.env
sudo systemctl restart orbit.service
```

Mets uniquement les comptes voulus dans `GOOGLE_ALLOWED_EMAILS`, séparés par des virgules. Le serveur vérifie l'adresse confirmée par Google et compare les adresses sans tenir compte des majuscules.

Chaque compte Google autorisé possède sa propre liste d'applications, identifiée par l'identifiant stable Google du compte; les favoris ne sont pas partagés. Définis `GOOGLE_DATA_OWNER_EMAIL` sur l'adresse qui doit conserver les applications déjà présentes dans `data/apps.json`. Au premier chargement connecté de ce compte, Orbit copie les données existantes et les favicons dans son espace dédié sans supprimer l'original. Les autres comptes commencent avec une liste vide. Si `GOOGLE_DATA_OWNER_EMAIL` est omis, la première adresse de `GOOGLE_ALLOWED_EMAILS` est utilisée.

Les connexions utilisent OAuth avec `state`, PKCE et des cookies `Secure`, `HttpOnly` et `SameSite=Lax`. Les cookies nécessitent HTTPS. Ne configure jamais une URL de redirection HTTP en production et ne place pas le secret client dans Git ou dans le navigateur.

## PDF Studio local

Orbit inclut un accès à PDF Studio, un atelier PDF privé basé sur Next.js 15, FastAPI, Python 3.12, pikepdf, LibreOffice headless et PostgreSQL. Il conserve les originaux, écrit chaque transformation dans une nouvelle version et n’envoie pas les fichiers à un fournisseur.

Le premier démarrage génère `pdf-studio/.env` avec un secret PostgreSQL aléatoire et le protège des commits. L’application, PostgreSQL, l’API et l’interface PDF Studio tournent dans des services Compose distincts. Seul Orbit publie un port sur localhost; les autres services restent sur le réseau Docker privé. Depuis Orbit, choisis **PDF Studio** dans la navigation : l’interface apparaît sous `/pdf`, sur le même domaine et dans le même onglet. Les détails d’architecture, de stockage et de sauvegarde sont dans [pdf-studio/README.md](pdf-studio/README.md).

## Éditeur d’images local

L’entrée **Éditeur image** ouvre une application React + TypeScript à `/image-editor/`, basée uniquement sur Canvas API. Elle permet d’importer des images PNG, JPEG ou WebP, de les retourner, pivoter, passer en niveaux de gris, régler la luminosité, annuler/rétablir et exporter en PNG, JPEG ou WebP. Les images restent dans la mémoire du navigateur et ne sont ni téléversées ni conservées après fermeture/rechargement; aucune donnée image n’est écrite sur le VPS. Elles ne sont donc pas sauvegardées par le serveur. Les limites actuelles sont 25 Mo, 40 mégapixels et 12 000 px par côté; les profils couleur avancés, outils professionnels et bibliothèques d’assets sont hors périmètre. Aucun compte ou secret externe n’est requis; en mode VPS, l’accès à l’interface reste protégé par la connexion Orbit.

Développement local : `cd image-editor && npm run setup && npm run dev`. `npm run setup` installe les dépendances et Chromium pour le test de fumée. Les commandes `npm test`, `npm run test:e2e`, `npm run build` et `npm run preview` valident/exécutent le projet en mode local de production. `image-editor/.env.example` documente l’absence de secrets et d’API externes. Dans Docker, l’éditeur est un service isolé sur le réseau privé Compose; Orbit le relaie à `/image-editor/` après authentification. Aucun port de l’éditeur n’est publié directement.

## Déployer sur un VPS Linux

Tout le déploiement applicatif passe par le [Dockerfile](Dockerfile) et `pdf-studio/compose.yaml` : Orbit, PDF Studio, son API et PostgreSQL sont des conteneurs séparés, démarrés ensemble par `orbit.service`. Seul Orbit est publié sur `127.0.0.1:3000`, derrière Caddy; les autres services ne publient aucun port. Le service systemd utilise Docker Compose et ne nécessite pas Node.js installé sur le VPS. Les données Orbit sont conservées dans `/var/lib/orbit/data`; les fichiers PDF et la base restent dans `pdf-studio/data/`. L'installation ne supprime pas les volumes.

Prérequis : Debian ou Ubuntu, un compte de connexion `dashboard` et le dépôt dans `/home/dashboard/DashBoard`. Le script installe Docker Engine et Compose depuis le dépôt officiel si Docker est absent. Le compte `dashboard` doit pouvoir écrire dans le dépôt et a accès au socket Docker; le groupe Docker confère pratiquement les droits root.

Après avoir récupéré le dépôt et vérifié que les changements locaux et les données de `data/apps.json` sont sauvegardés, lance une seule fois depuis root :

```bash
cd /home/dashboard/DashBoard
bash deploy/deploy.sh install
```

Cette commande vérifie les prérequis, sauvegarde les fichiers systemd/sudoers existants, installe `orbit.service`, configure l’autorisation sudo restreinte et démarre Orbit avec PDF Studio. Le premier démarrage crée `pdf-studio/.env`; ne partage jamais ce fichier. Les journaux sont disponibles avec `journalctl -u orbit.service -n 100 --no-pager`.

Avant l’installation, place les identifiants Google et la whitelist dans `/etc/orbit/orbit.env` avec le propriétaire `root:root` et les permissions `600`, selon la section [Protéger l’accès avec Google](#protéger-laccès-avec-google). Le secret PostgreSQL est généré automatiquement s’il n’existe pas. Au premier lancement sur ce VPS, le script copie aussi les données Orbit existantes vers `/var/lib/orbit/data`. Si PostgreSQL a déjà été initialisé avec un autre mot de passe que celui de `pdf-studio/.env`, l’API ne pourra pas démarrer. Synchronise alors les mots de passe une seule fois sans supprimer la base : lance `docker compose --env-file pdf-studio/.env -f pdf-studio/compose.yaml exec postgres psql -U pdf_local -d pdf_local`, tape `\password pdf_local`, saisis le mot de passe `POSTGRES_PASSWORD` demandé dans `.env` deux fois puis quitte avec `\q`. Ne colle jamais ce secret dans le terminal partagé ou dans Git.

Pour les mises à jour suivantes, connecte-toi comme `dashboard` et lance :

```bash
cd /home/dashboard/DashBoard
./deploy/deploy.sh deploy
```

Le mode `deploy` refuse les changements locaux, ne fait qu’un `git pull --ff-only`, redémarre `orbit.service` sans demande interactive puis attend la réponse de PDF Studio. Si Git détecte une divergence ou des données modifiées, le script s’arrête sans les écraser.

## Installer Orbit comme une PWA

Orbit est installable depuis son URL HTTPS ou depuis `localhost`. Dans le navigateur du téléphone, ouvre le site puis choisis **Ajouter à l'écran d'accueil** / **Installer l'application**. Sur iPhone, utilise **Partager → Sur l'écran d'accueil** dans Safari.

Le service worker met en cache uniquement la coque de l'application et ses icônes. Les données, les ajouts, suppressions et contrôles de disponibilité nécessitent une connexion au serveur ; les réponses de l'API ne sont jamais mises en cache. En cas de redéploiement, ferme puis rouvre l'application installée si une ancienne version de l'interface reste affichée.

Le manifeste, la page, les scripts et les styles sont servis avec revalidation pour que les versions installées récupèrent les mises à jour. Pour publier une mise à jour sur le VPS, utilise `./deploy/deploy.sh deploy` avec le compte `dashboard`.
