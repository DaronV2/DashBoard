# PDF Studio local

Atelier PDF personnel intégré à Orbit. Le traitement s’exécute dans les conteneurs locaux, sans compte, facturation, télémétrie, analytics ni service de contrôle hébergé.

## Démarrer

Prérequis : Node.js 18+ et Docker avec Docker Compose v2. Depuis la racine du dépôt, une seule commande construit et démarre Orbit et PDF Studio :

```bash
npm start
```

Ouvre <http://127.0.0.1:3000>, puis choisis **PDF Studio** dans la navigation Orbit. Ce premier démarrage crée `pdf-studio/.env` et un mot de passe PostgreSQL aléatoire avec les permissions `0600`, puis construit l’image Orbit, Next.js 15, l’API FastAPI/Python 3.12 et PostgreSQL. Les images et dépendances doivent être disponibles au premier build. Arrête les services avec `Ctrl+C`.

L’atelier est servi sous <http://127.0.0.1:3000/pdf>, sur la même origine et dans le même onglet qu’Orbit. Orbit relaie les requêtes vers le service web sur le réseau Docker privé. Seul le port local 3000 d’Orbit est publié; les services PDF et PostgreSQL ne sont pas directement accessibles depuis l’hôte.

## Architecture

- `web/` : interface Next.js 15, montée sous le chemin `/pdf`, et proxy vers l’API FastAPI. Le proxy n’expose pas directement PostgreSQL.
- `api/` : Python 3.12, FastAPI, pikepdf, PyMuPDF, OCRmyPDF/Tesseract, et conversion Office par LibreOffice headless.
- `compose.yaml` : Orbit, PostgreSQL 16, API et interface sur un réseau Docker privé. Seul Orbit est lié à `127.0.0.1:3000`; PostgreSQL, l’API et le service web ne publient aucun port.
- `data/originals/` : copies originales reçues, jamais modifiées par une transformation.
- `data/outputs/` : sorties PDF immuables avec révision (`v001`, `v002`, …).
- `data/postgres/` : métadonnées, invitations, consentements et journal d’événements.
- `data/tmp/` : espace temporaire de conversion et d’OCR.

Les originaux et sorties sont supprimés après 30 jours. L’expiration est vérifiée au démarrage puis toutes les heures. Une suppression manuelle retire les fichiers mais garde l’événement d’audit. Les noms de fichiers sont réduits à un nom sûr et les envois sont limités à 100 Mo.

## Opérations

Fusionner, scinder par plages, réordonner, pivoter, compresser, ajouter un filigrane ou une annotation, caviarder du texte exact, OCR en français/anglais, convertir les formats Office courants en PDF, prévisualiser les pages et télécharger chaque version. Les champs, signatures existantes, polices ou protections peuvent être modifiés par une transformation : les avertissements sont affichés lorsqu’ils sont détectés. Vérifie le PDF de sortie, en particulier après un caviardage ou une conversion.

Le mode signature permet de placer un champ dans l’aperçu, de créer un lien local à transmettre manuellement, d’enregistrer le nom, le consentement et son horodatage, puis de produire un PDF final et une empreinte SHA-256 dans le journal. Aucun courriel n’est envoyé. Ce n’est ni une signature électronique qualifiée ni réglementée, et il n’y a pas de vérification d’identité. Les liens ne sont accessibles que depuis la machine locale.

**Réserve l’outil aux usages à faible enjeu.** Il ne remplace ni un outil de signature réglementé, ni la vérification d’identité gouvernementale, ni l’édition Acrobat complète, ni la gouvernance documentaire d’entreprise.

## Permissions et confidentialité

Le site, l’API et PostgreSQL écoutent uniquement dans la machine/réseau Docker local ; le port web est lié à la boucle locale et le port PostgreSQL n’est pas publié. L’API n’a pas de comptes ou d’authentification : ne change pas cette liaison en `0.0.0.0`, ne transfère pas le port et n’expose pas l’instance au réseau. Une invitation est un lien porteur : transmets-le uniquement au signataire prévu. Les PDF et données de consentement sont conservés dans le dossier local `pdf-studio/data/`.

Le secret PostgreSQL est créé au premier démarrage dans `pdf-studio/.env`, ignoré par Git. `pdf-studio/.env.example` ne contient qu’un marqueur de génération, jamais un vrai secret. Ne partage pas ce fichier ni les sauvegardes. Orbit est construit depuis le Dockerfile racine et les secrets Google/Vercel lui sont transmis par l’environnement Compose; sur le VPS, systemd les charge depuis `/etc/orbit/orbit.env`. Les transformations ne modifient jamais l’original ; une suppression ou expiration explicite enlève toutefois les fichiers locaux.

## Sauvegarde et export

Le bouton **Exporter la sauvegarde** télécharge une archive ZIP contenant les originaux encore présents, les sorties, les métadonnées exportées, les empreintes et le journal d’audit. Range l’archive dans un emplacement chiffré auquel toi seul as accès.

Pour une sauvegarde complète incluant PostgreSQL, exécute depuis la racine pendant que les services tournent :

```bash
docker compose --env-file pdf-studio/.env -f pdf-studio/compose.yaml exec -T postgres pg_dump -U pdf_local pdf_local > pdf-studio/backup.sql
```

Arrête ensuite les services et copie `pdf-studio/data/` vers ton emplacement de sauvegarde chiffré. Protège `backup.sql` comme les PDF : il contient des métadonnées personnelles. Pour restaurer le dump sur une instance démarrée, utilise :

```bash
docker compose --env-file pdf-studio/.env -f pdf-studio/compose.yaml exec -T postgres psql -U pdf_local pdf_local < pdf-studio/backup.sql
```

## Tests

Le test de transformation et le parcours HTTP de bout en bout sont dans `api/tests/`. Après avoir démarré la stack, lance :

```bash
docker compose --env-file pdf-studio/.env -f pdf-studio/compose.yaml exec -T api pytest -q tests
```

Le parcours de bout en bout nécessite PostgreSQL en cours d’exécution. Le contrôle TypeScript et le build de l’interface se lancent depuis la racine avec `npm --prefix pdf-studio/web run typecheck` et `npm --prefix pdf-studio/web run build`.