# Déploiement de Bebert AI

Un serveur Linux, Docker et un nom de domaine. Tout tourne avec docker compose : l'app, le worker d'indexation,
Redis, Qdrant, Caddy (HTTPS) et les sauvegardes. Les modèles d'IA sont ceux des fournisseurs distants, ajoutés
par un administrateur avec la clé API de l'instance : aucun GPU n'est nécessaire.

## 1. Prérequis

- Un serveur Linux (Ubuntu 24.04 par exemple) avec **Docker** et le plugin **docker compose**.
- Un **nom de domaine** dont l'enregistrement A (et AAAA en IPv6) pointe vers le serveur.
- Les ports **80 et 443 ouverts** : Caddy y obtient et renouvelle seul le certificat Let's Encrypt.

## 2. Installation

```sh
git clone <dépôt> bebert-ai && cd bebert-ai
cp .env.example .env
chmod 600 .env    # il contient les secrets : lisible par son propriétaire seulement
```

Dans `.env`, renseigner :

| Variable | Valeur |
|---|---|
| `DOMAIN` | le domaine, par exemple `bebert.exemple.fr` |
| `APP_URL` | `https://<DOMAIN>` (liens des emails, cookies sécurisés) |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | `openssl rand -base64 32` : **à ne jamais changer ni perdre**, les clés API et les connexions Google Drive enregistrées en dépendent |
| `ADMIN_EMAIL` | l'adresse du premier administrateur |

L'app refuse de démarrer sans `BETTER_AUTH_SECRET` ni `ENCRYPTION_KEY`.

```sh
docker compose up -d --build
docker compose ps    # tous les services « running », l'app « healthy »
```

### Premier administrateur

Tant qu'aucun compte n'existe, chaque démarrage crée une invitation pour `ADMIN_EMAIL`. En attendant l'envoi des
emails (voir 8), le lien est dans les logs :

```sh
docker compose logs app | grep invitation
```

Ouvrir le lien, choisir un mot de passe. Les autres comptes s'invitent ensuite depuis Administration > Utilisateurs.

### Fournisseurs d'IA

Une seule configuration pour toute l'instance, faite par un administrateur dans Administration : il y ajoute les
fournisseurs avec leur clé API (Anthropic ou Ollama Cloud pour la génération, Voyage AI, Google Gemini ou DeepInfra pour
l'embedding), active les modèles proposés aux utilisateurs et choisit dans le pipeline les modèles de génération et
d'embedding. Un bandeau le rappelle aux administrateurs tant que ce n'est pas fait. Les utilisateurs n'ont rien à
configurer. Changer d'embedding passe les documents de tous les utilisateurs en « à réindexer » : la réindexation se
lance depuis Administration > Indexation.

### Google Drive (facultatif)

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` et `GOOGLE_REDIRECT_URI=https://<DOMAIN>/api/google-drive/callback`, la même
adresse étant déclarée dans la console Google. Tant que l'app OAuth est en mode « test », chaque utilisateur doit y être
ajouté comme utilisateur de test (100 au plus) et sa connexion expire au bout de 7 jours.

## 3. Mise à jour

```sh
docker compose exec backup npm run backup    # une sauvegarde avant
git pull
docker compose up -d --build
```

Les migrations de la base s'appliquent seules au démarrage de l'app.

### Passage à la 0.4.0 (configuration d'IA unique)

La migration `20261230120000_instance_config` garde les fournisseurs et le pipeline de l'administrateur le plus ancien,
supprime ceux des autres utilisateurs et passe en « à réindexer » leurs documents dont l'embedding différait. Elle
n'est **pas transactionnelle** (SQLite) : un échec au milieu laisse une base à moitié migrée, qu'on ne peut pas rejouer.

Dans cet ordre, la mise à jour se fait ainsi (au lieu de la procédure ci-dessus) :

```sh
git fetch --tags
git checkout v0.4.0
docker compose build              # pendant que l'ancienne version sert encore
docker compose stop caddy         # plus d'accès des utilisateurs : plus rien ne s'écrit

# Contrôle « Avant », gardé dans un fichier. Rien ne doit être en cours : aucun document PENDING/PROCESSING
# (sinon attendre que le worker finisse et relancer), 0 import de paquet.
CHECK='const db = new (require("better-sqlite3"))("/app/data/database/bebertai.db", { readonly: true });
console.table(db.prepare("SELECT userId, indexingStatus, count(*) n FROM Document GROUP BY 1,2").all());
console.table(db.prepare("SELECT count(*) imports FROM BundleJob WHERE kind = ? AND status IN (?, ?)").all("IMPORT", "QUEUED", "RUNNING"));'
docker compose exec -T backup node -e "$CHECK" | tee avant-0.4.0.txt

# Une sauvegarde à part, hors de la rotation nocturne (qui ne touche qu'aux dossiers datés de ./backups).
docker compose exec -e BACKUP_PATH=/app/backups/avant-0.4.0 backup npm run backup
ls backups/avant-0.4.0            # noter le dossier <date> créé

docker compose up -d              # la migration passe au démarrage de l'app
docker compose ps                 # l'app « healthy »
```

Contrôle « Après », comparé à celui d'avant :

```sh
docker compose exec -T backup node -e "$CHECK" | tee apres-0.4.0.txt
diff avant-0.4.0.txt apres-0.4.0.txt
docker compose logs app | grep -i "vecteurs périmés"    # aucune ligne attendue
```

Le total de documents est inchangé, l'administrateur garde ses documents PROCESSED, et seuls les PROCESSED des autres
utilisateurs dont l'embedding différait sont passés en NEEDREINDEX. La réindexation se lance ensuite depuis
Administration > Indexation.

**Si la migration échoue** (l'app redémarre en boucle, `docker compose logs app` montre l'erreur), restaurer la
sauvegarde et revenir à la version précédente **avant** de redémarrer, sinon la migration est relancée :

```sh
docker compose stop caddy app worker backup
docker compose up -d qdrant
docker compose run --rm --no-deps backup npx tsx scripts/restore.ts /app/backups/avant-0.4.0/<date>
git checkout v0.3.3               # le tag qui était en production
docker compose up -d --build
```

**Ne jamais utiliser `prisma migrate resolve`** : la migration déjà à moitié appliquée échouerait au rejeu
(`no such column: u.userId`).

## 4. Sauvegardes

Le service `backup` sauvegarde chaque nuit à 3 h (UTC), dans `./backups/<date>` sur le serveur :

- `bebertai.db` : la base, copiée à chaud ;
- `documents.tar.gz` : les fichiers importés ;
- `qdrant/` : un snapshot de chaque collection et la liste des alias.

Sont gardées les **4 dernières sauvegardes et les 2 derniers dimanches**. Une sauvegarde à la main :

```sh
docker compose exec backup npm run backup
```

Les sauvegardes restent sur le serveur : elles ne protègent pas d'une panne de son disque. Les copier ailleurs
(un autre serveur, un stockage S3) dès que possible.

**Ne pas copier `bebertai.db` à la main pendant que l'app tourne** : une copie prise au milieu d'une écriture est
incohérente. Utiliser le script de sauvegarde, qui copie la base de façon sûre.

## 5. Restauration

```sh
docker compose stop caddy app worker backup    # plus d'écriture pendant la restauration
docker compose up -d qdrant
docker compose run --rm --no-deps backup npx tsx scripts/restore.ts /app/backups/<date>
docker compose up -d
```

La base, les documents et les collections Qdrant sont remplacés par ceux de la sauvegarde.

## 6. Charge

Dans `.env` :

- `INDEXING_CPU_SLOTS` (2) : documents extraits en même temps (texte, OCR).
- `INDEXING_GPU_SLOTS` (1) : documents envoyés à l'embedding en même temps. 1 avec Ollama sur la même machine, davantage avec une API distante.
- `INDEXING_VISION_SLOTS` (4) : images lues en même temps par le modèle de vision (appels distants, sans CPU ni GPU) ; à baisser si le fournisseur limite le débit (erreurs 429).
- `INDEXING_OCR_THREADS` (tous les cœurs moins deux) : processus Tesseract pour tout le worker, en priorité basse.

Mesurer avec le test de charge (`npm run bench:load`, voir `scripts/load-test.ts`) et le débit d'indexation (`npm run bench:throughput`, voir `scripts/bench-throughput.ts`).

Limites d'import : 100 Mo par fichier, 300 Mo par import.

## 7. Surveillance

- `https://<DOMAIN>/api/health` répond `{"ok":true}` quand l'app est prête : à brancher sur un service de
  surveillance (UptimeRobot, Uptime Kuma…).
- `docker compose ps` et `docker compose logs -f <service>` ; les logs sont limités à 30 Mo par service.
- Tous les services redémarrent seuls après un plantage ou un redémarrage du serveur.

## 8. Pas encore en place

- La copie des sauvegardes hors du serveur.

Les emails (invitations, mot de passe oublié) partent par SMTP quand `SMTP_HOST` est rempli dans `.env`
(voir `.env.example`) ; sans lui, ils sont écrits dans les logs de l'app (`docker compose logs app | grep -A3 "\[email\]"`).
