# Déploiement de Bebert AI

Un serveur Linux, Docker et un nom de domaine. Tout tourne avec docker compose : l'app, le worker d'indexation,
PostgreSQL, Redis, Qdrant, Caddy (HTTPS) et les sauvegardes. Les modèles d'IA sont ceux des fournisseurs distants, ajoutés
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
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` (lettres et chiffres seulement : il entre dans l'adresse de la base) : **à ne pas changer** une fois la base créée |

L'app refuse de démarrer sans `BETTER_AUTH_SECRET` ni `ENCRYPTION_KEY`, docker compose sans `POSTGRES_PASSWORD`.
PostgreSQL n'est joignable que par les autres services (aucun port publié), ses données sont dans le volume `postgres`.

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

Le fournisseur « Compatible OpenAI (vLLM, etc.) » appelle telle quelle l'URL choisie par l'administrateur.

### Modèles locaux avec vLLM

Ce réglage concerne la machine d'indexation avec GPU, pas le VPS, qui n'en a pas. Détails et mesures : README, « Modèles
locaux avec vLLM ».

1. `docker compose -f docker-compose.vllm.yml up -d` démarre GLM-OCR sur le port 8001 et Qwen3-4B-AWQ sur le
   port 8002, soit 9,2 Go sur une carte de 12 Go.
2. Ollama passe sur le CPU sans que le modèle d'embedding change de nom : variable utilisateur
   `CUDA_VISIBLE_DEVICES=-1`, puis redémarrage d'Ollama. Sinon, sous Windows, le GPU plein déborde sur la mémoire
   partagée et le débit s'effondre.
3. Créer deux fournisseurs « Compatible OpenAI », d'URL `http://127.0.0.1:8001/v1` et `http://127.0.0.1:8002/v1`. Il
   faut écrire `127.0.0.1` : `localhost` peut aboutir à `[::1]`, où WSL écoute parfois sur le même port. Les ports ne
   sont publiés que sur `127.0.0.1`, car vLLM n'a pas de clé et Docker contourne le pare-feu. Pour l'exposer
   ailleurs, ajouter `--api-key` côté vLLM et la même clé dans le fournisseur. Cocher
   « Vision » sur GLM-OCR et « Génération » sur Qwen3, puis choisir le mode « OCR + description » dans le pipeline.
4. Dans `.env` : `INDEXING_VISION_SLOTS=8` et `INDEXING_GPU_SLOTS=1`. On obtient environ 11 images/min, contre 6,7 avec
   Ollama seul ; l'embedding sur le CPU limite le débit.
5. `VLLM_SERVER_DEV_MODE=1` (mode sommeil, pour la pause de l'indexation) ouvre aussi les routes de développement de
   vLLM (`/collective_rpc`, `/reset_*`...) : réservé à cette machine mono-utilisateur, jamais sur le VPS.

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

Les migrations de la base s'appliquent seules au démarrage de l'app, chacune dans une transaction (PostgreSQL) : une
migration qui échoue ne laisse rien à moitié fait.

### Passage à PostgreSQL (depuis une version SQLite)

Jusqu'à la 0.4.x, la base était un fichier SQLite (`/app/data/database/bebertai.db` dans le volume `data`). Les
versions suivantes utilisent le service `postgres` ; `scripts/migrate-sqlite-to-postgres.ts` y recopie les données
(ids, dates, JSON, comptes et sessions compris), en une transaction, et compare le nombre de lignes de chaque table et
quelques valeurs avant de valider. Le fichier SQLite n'est que lu : il reste le moyen de revenir en arrière. Les vecteurs
(Qdrant) et les documents ne bougent pas. Durée mesurée : 6 s pour 28 000 documents, 30 000 tâches d'indexation et
25 000 embeddings en cache.

1. **La base SQLite doit être à jour** : la dernière version SQLite (0.4.x, voir « Passage à la 0.4.0 ») doit tourner ;
   l'outil refuse une base dont des migrations manquent.
2. Attendre que rien ne soit en cours d'indexation ni d'import (Administration > Indexation), puis :

```sh
docker compose stop caddy                     # plus d'accès des utilisateurs
docker compose exec backup npm run backup     # dernière sauvegarde SQLite (bebertai.db), gardée par la rotation 4 jours
docker compose stop app worker backup         # plus rien n'écrit dans le fichier SQLite

git fetch --tags
git checkout <version PostgreSQL>
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >> .env
docker compose build

# Contrôle sur une copie de la base SQLite (dans le conteneur, supprimée avec lui) : les textes contenant le caractère
# NUL, que PostgreSQL refuse. L'outil le retire et compte ces lignes ; un total non nul signale des extraits abîmés
# (un TXT en UTF-16 par exemple), à réindexer ensuite.
CHECK='const db = new (require("better-sqlite3"))("/tmp/controle.db", { readonly: true });
console.log("chunks :", db.prepare(`SELECT count(*) n FROM "Chunk" WHERE instr("text", char(0)) > 0`).get().n);
console.log("messages :", db.prepare(`SELECT count(*) n FROM "Message" WHERE instr("content", char(0)) > 0 OR instr("sources", ?) > 0`).get("\\u0000").n);'
docker compose run --rm --no-deps -e CHECK="$CHECK" app sh -c 'cp /app/data/database/bebertai.db /tmp/controle.db && node -e "$CHECK"'

docker compose up -d --wait postgres redis qdrant   # attend postgres « healthy » : run --no-deps ne l'attend pas
docker compose run --rm --no-deps app npx prisma migrate deploy
docker compose run --rm --no-deps app npx tsx scripts/migrate-sqlite-to-postgres.ts /app/data/database/bebertai.db
# Affiche les lignes de chaque table (et celles dont les caractères NUL ont été retirés) puis « Migration terminée
# et vérifiée » ; sinon rien n'est écrit.

docker compose up -d
docker compose ps                             # l'app « healthy »
docker compose exec backup npm run backup     # première sauvegarde PostgreSQL (bebertai.dump)
```

Contrôler : connexion, page Documents (même total), une question dans le chat, Administration > Indexation.

**Si la migration échoue** : rien n'a été écrit dans PostgreSQL (une transaction) ; corriger la cause et la relancer.
Une base PostgreSQL non vide est refusée : si l'app a démarré avant la copie (elle crée l'invitation du premier
administrateur et les capacités des modèles), repartir d'un volume neuf : `docker compose rm -sf postgres`,
`docker volume rm <projet>_postgres`, puis reprendre à `docker compose up -d --wait postgres redis qdrant`.

**Retour arrière** (tant que le fichier SQLite est là, mais ce qui a été écrit dans PostgreSQL depuis est perdu) :

```sh
docker compose stop caddy app worker backup
git checkout v0.4.x                           # le tag SQLite qui était en production
docker compose up -d --build                  # relit /app/data/database/bebertai.db, le volume postgres est ignoré
```

Le fichier `bebertai.db` peut être supprimé du volume `data` une fois la nouvelle version validée.

### Pages sans contenu exploitable (images déjà lues par la vision)

Les images lues depuis cette version sont classées à leur lecture. Celles lues avant le sont depuis leur description
enregistrée, sans relire les images (≈ 1 $ pour 27 000 descriptions avec Claude Haiku 5.5) :

```sh
docker compose run --rm --no-deps app npm run classify:empty-pages -- --dry-run --limit 300   # coût estimé, comptes et exemples, rien d'écrit
docker compose run --rm --no-deps app npm run classify:empty-pages                            # applique ; relançable, ne refait que le reste
```

### Passage à la 0.4.0 (configuration d'IA unique, version SQLite)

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

- `bebertai.dump` : la base (`pg_dump`, format custom), copiée à chaud en un seul instantané cohérent ;
- `documents.tar.gz` : les fichiers importés ;
- `qdrant/` : un snapshot de chaque collection et la liste des alias.

Sont gardées les **4 dernières sauvegardes et les 2 derniers dimanches**. Une sauvegarde à la main :

```sh
docker compose exec backup npm run backup
```

Les sauvegardes restent sur le serveur : elles ne protègent pas d'une panne de son disque. Les copier ailleurs
(un autre serveur, un stockage S3) dès que possible.

## 5. Restauration

```sh
docker compose stop caddy app worker backup    # plus d'écriture pendant la restauration
docker compose up -d --wait postgres qdrant
docker compose run --rm --no-deps backup npx tsx scripts/restore.ts /app/backups/<date>
docker compose up -d
```

La base (`pg_restore --clean`, en une transaction), les documents et les collections Qdrant sont remplacés par ceux de
la sauvegarde. Restaurer avec la version de Bebert AI qui a fait la sauvegarde : `--clean` ne supprime que les tables du
dump, une table ajoutée depuis par une migration resterait et la migration échouerait ensuite. `pg_restore` doit aussi
être d'une version au moins égale au `pg_dump` qui l'a écrite (le client 17 de l'image avec le serveur 17). Les
sauvegardes d'avant PostgreSQL (`bebertai.db`) se restaurent avec la version SQLite qui les a faites.

## 6. Charge

Dans `.env` :

- `INDEXING_CPU_SLOTS` (2) : documents extraits en même temps (texte, OCR).
- `INDEXING_GPU_SLOTS` (1) : documents envoyés à l'embedding en même temps. 1 avec Ollama sur la même machine, davantage avec une API distante.
- `INDEXING_VISION_SLOTS` (4) : images lues en même temps par le modèle de vision (appels distants, sans CPU ni GPU), ou par OCR et description ; à baisser si le fournisseur limite le débit (erreurs 429). Avec Ollama local, 1 ou 2, et `OLLAMA_NUM_PARALLEL` au moins égal côté Ollama. Changer de méthode de lecture des images, ou de modèle (vision, OCR ou description), ne relit aucune image déjà lue : seul le bouton « Relire toutes les images avec la méthode actuelle » (Administration > Indexation) le fait.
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
