# Bebert AI

Bebert AI est une application desktop personnelle destinée à centraliser et exploiter une documentation technique à l’aide de l’IA.

L’objectif est de regrouper des documents (PDF, TXT, DOCX, etc.), de les indexer automatiquement et de dialoguer avec un modèle de langage en s’appuyant sur un moteur RAG. Les modèles viennent de fournisseurs d’IA externes qu’un administrateur ajoute pour toute l’instance avec leur clé API : Anthropic ou Ollama Cloud pour la génération, Voyage AI, Google Gemini ou DeepInfra pour l’embedding. Sur une machine avec Ollama, le fournisseur « Ollama local » indexe gratuitement, et l’export `.bebert` transfère ensuite le résultat vers une autre instance sans rien réindexer.

Documents, base et vecteurs restent sur le serveur de l’application, avec une interface simple destinée à un usage quotidien et une configuration avancée séparée.

## Fonctionnalités

- Import de documents locaux par fichiers, dossiers ou drag & drop
- Import depuis Google Drive (fichiers et dossiers), sans copie locale des fichiers
- Détection des formats et calcul de checksum SHA-256
- Détection et gestion des doublons
- Gestion des conflits avec remplacement ou ignore
- Stockage persistant des documents
- Extraction de contenu depuis PDF, TXT et DOCX
- Découpage des documents en chunks configurables
- Génération d’embeddings
- Stockage des vecteurs dans Qdrant
- Recherche sémantique
- Chat avec le modèle de génération choisi par l’utilisateur
- Réponses générées avec contexte documentaire (RAG)
- Streaming des réponses
- Indexation asynchrone avec BullMQ
- Suivi de la progression de l’indexation en temps réel via SSE
- Configuration du pipeline d’import, d’extraction, de chunking, d’embedding, de retrieval et de génération
- Export et import de documents indexés (fichier `.bebert` : texte découpé, vecteurs et fichiers), sans réindexation
- Réindexation limitée à l’embedding quand seul le modèle d’embedding change (pas de nouvel OCR)

## Architecture

Bebert AI repose sur une application Next.js qui orchestre l’interface, les API et la logique métier. Prisma et PostgreSQL assurent la persistance des données, Qdrant stocke les vecteurs et les modèles viennent des fournisseurs de l’instance, ajoutés par un administrateur avec leur clé API (Anthropic, Ollama Cloud, Voyage AI, Google Gemini).

L’indexation documentaire est exécutée en arrière-plan par un worker BullMQ connecté à Redis.

Le pipeline d’indexation suit les étapes : **Import → Extraction → Chunking → Persistance → Embeddings → Qdrant**.

Lors d’une conversation, les chunks pertinents sont récupérés depuis Qdrant puis transmis au modèle de génération avec la question de l’utilisateur.

## Stack

### Application
- Next.js
- React
- TypeScript
- Tailwind CSS
- shadcn/ui

### Données
- Prisma
- PostgreSQL 17

### IA
- Anthropic, Ollama Cloud, Ollama local, Voyage AI, Google Gemini, DeepInfra
- AIProviderRegistry
- Qdrant

### Jobs
- BullMQ
- Redis
- Server-Sent Events (SSE)

### Traitement documentaire
- `unpdf` pour les PDF
- `mammoth` pour les DOCX
- Tesseract (CLI) pour l’OCR, Poppler (`pdftoppm`) pour le rendu des pages PDF
- `RecursiveCharacterTextSplitter` pour le chunking

## Structure du projet

```text
src/
├── app/                 # Pages et routes Next.js
├── components/          # Composants React
├── hooks/               # Hooks React
├── lib/
│   ├── ai/              # Providers et moteur IA
│   ├── bundle/          # Export et import des fichiers .bebert
│   ├── documents/       # Import et stockage documentaire
│   ├── mutations/       # Écritures DB
│   ├── queries/         # Lectures DB
│   ├── rag/             # Extraction, chunking, embeddings, retrieval
│   └── queue/           # Files BullMQ
├── types/               # Types partagés
└── workers/             # Workers BullMQ
scripts/
├── eval-retrieval/      # Évaluation de la recherche (npm run eval:retrieval), voir son README
├── bench-indexing.ts    # Chronométrage de l'OCR et de l'embedding (npm run bench:indexing)
└── eval-embedding-compat.ts  # Compatibilité d'un modèle d'embedding entre Ollama et un fournisseur (npm run eval:compat)
```

## Prérequis

- Bun
- Node.js
- Redis
- Qdrant

Les services Redis et Qdrant peuvent être exécutés localement ou via Docker.

### OCR (optionnel)

L’OCR (activable dans Administration > Pipeline > Extraction) appelle deux exécutables qui doivent être dans le `PATH` du worker :

- `tesseract` avec les données des langues utilisées (`fra`, `eng`, `deu`, `rus`)
- `pdftoppm` (Poppler)

```bash
# Debian / Ubuntu
sudo apt install tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng tesseract-ocr-deu tesseract-ocr-rus poppler-utils
# macOS
brew install tesseract tesseract-lang poppler
# Alpine (image Docker, déjà inclus dans le Dockerfile)
apk add tesseract-ocr tesseract-ocr-data-fra tesseract-ocr-data-eng tesseract-ocr-data-deu tesseract-ocr-data-rus poppler-utils
```

Sous Windows : installer Tesseract (`winget install UB-Mannheim.TesseractOCR`) et Poppler (`winget install oschwartz10612.Poppler`), ajouter `C:\Program Files\Tesseract-OCR` au `PATH`, puis copier les fichiers `fra` / `deu` / `rus.traineddata` (dépôt [tesseract-ocr/tessdata](https://github.com/tesseract-ocr/tessdata)) dans son dossier `tessdata`. Redémarrer VS Code / le terminal ensuite : `tesseract --list-langs` doit lister les langues.

Le panneau propose les langues installées pour Tesseract (`tesseract --list-langs`) : pour en ajouter une, il suffit de déposer son fichier `.traineddata` dans le dossier `tessdata` puis de recharger la page.

Pour un PDF, chaque page est d’abord extraite nativement ; seules les pages contenant moins de lettres/chiffres que le seuil configuré (50 par défaut) sont rendues en image et passées à Tesseract. Les images PNG/JPEG ne passent jamais par l’OCR (voir « Indexation des images »).

## Installation

Cloner le projet :

```bash
git clone https://github.com/vbarrey/bebertAI.git
cd bebertAI
```

Installer les dépendances :

```bash
bun install
```

Lancer PostgreSQL 17 (la base de l’application, et le serveur sur lequel les tests créent les leurs) :

```bash
docker run -d --name bebert-postgres -e POSTGRES_USER=bebert -e POSTGRES_PASSWORD=bebert -e POSTGRES_DB=bebertai -p 5432:5432 -v bebert-postgres:/var/lib/postgresql/data postgres:17.12-alpine
```

Configurer les variables d’environnement nécessaires.

Exemple :

```env
DATABASE_URL="postgresql://bebert:bebert@localhost:5432/bebertai"

DOCUMENTS_STORAGE_PATH="./data/documents"

REDIS_URL="redis://localhost:6379"
QDRANT_URL="http://localhost:6333"

# Optionnel : les exports et imports .bebert en cours (supprimés au bout de 24 h)
BUNDLES_PATH="./data/bundles"
# Optionnel : propose le fournisseur « Ollama local » (laisser vide sur un serveur sans Ollama)
OLLAMA_URL="http://localhost:11434"
```

Initialiser Prisma :

```bash
bunx prisma generate
bunx prisma migrate deploy
```

Lancer l’application et le worker :

```bash
bun dev
```

L’application est ensuite disponible sur `http://localhost:3000`.

Lancer les tests :

```bash
bun run test
```

Les tests utilisant le vrai moteur OCR sont ignorés si `tesseract` ou `pdftoppm` est absent. Les tests de la base créent chacun une base PostgreSQL temporaire (`bebert_test_…`), supprimée à la fin, sur le serveur de `TEST_DATABASE_URL`, lu dans `.env` ou l’environnement et obligatoire (par exemple `postgresql://bebert:bebert@localhost:5432/bebertai`, le conteneur ci-dessus) : son utilisateur doit pouvoir créer des bases.

## Docker

`docker-compose.yml` lance toute l’application : l’app Next.js, le worker d’indexation, PostgreSQL, Redis et Qdrant. Le `.env` donne le mot de passe de PostgreSQL (`POSTGRES_PASSWORD`, obligatoire) et les clés Google Drive, les adresses des services sont fixées par le compose.

```bash
docker compose up -d --build
```

Fournisseurs, modèles et pipeline sont communs à toute l’instance et réservés aux administrateurs : un administrateur ajoute les fournisseurs avec leur clé API (Anthropic ou Ollama Cloud pour la génération, Voyage AI ou Google Gemini pour l’embedding) dans Administration > Fournisseurs et modèles, puis choisit les modèles de génération et d’embedding dans Administration > Pipeline, aucun n’étant réglé par défaut. Tant que ce n’est pas fait, un bandeau le rappelle aux administrateurs ; les utilisateurs n’ont rien à configurer.

L’application est servie par Caddy en HTTPS sur `DOMAIN` : `https://localhost` par défaut, avec un certificat local que le navigateur signale à la première visite. Elle se configure ensuite dans Administration > Fournisseurs et modèles puis Administration > Pipeline. La base est dans le volume `postgres`, les documents dans le volume `data`, séparé du dossier `data/` local.

Pour un serveur exposé sur Internet (domaine, secrets, premier administrateur, sauvegardes, restauration, mises à jour) : voir [DEPLOY.md](DEPLOY.md).

## Stockage des documents

Les fichiers locaux sont stockés en dehors de la base de données.

La base contient uniquement un chemin relatif associé au document.

Chaque fichier est physiquement nommé avec l’UUID du document :

```text
data/documents/
└── <document-id>
```

Le nom original est conservé dans `Document.displayName`.

## Pipeline d’indexation

Lorsqu’un document est indexé, il suit le pipeline :

**Document → Extraction (native, puis OCR si nécessaire) → Chunking → Prisma → Embedding → Qdrant**

Les chunks sont conservés dans PostgreSQL avec leur contenu et leurs métadonnées (page, bounding box, etc.).

Les embeddings sont stockés dans Qdrant avec les identifiants du document et du chunk.

### Indexation des images

Les images PNG et JPEG sont indexées par le même worker, sans OCR ni analyse visuelle : leur texte indexé est leur nom de fichier (nettoyé des `_`, `-` et de l’extension) et les métadonnées textuelles saisies par une personne, quand elles existent :

- PNG : blocs texte `Title`, `Description`, `Comment`, `Keywords` ;
- JPEG : commentaire (`COM`) et champs EXIF `ImageDescription`, `XPTitle`, `XPSubject`, `XPComment`, `XPKeywords` (Titre, Objet, Commentaires et Mots-clés des propriétés Windows).

Les métadonnées techniques (appareil, dates, GPS) sont ignorées. Un nom de fichier explicite (`char_renault_FT_1917.jpg`) suffit donc à retrouver une image par recherche sémantique.

### Modèles locaux avec vLLM

Pour lire un gros fonds d'images en mode « OCR + description » sur la machine d'indexation (une carte NVIDIA, pas le
VPS, qui n'a pas de GPU), `docker-compose.vllm.yml` lance deux instances [vLLM](https://docs.vllm.ai) qui gardent chacune
leur modèle en mémoire et lisent plusieurs images à la fois. L'embedding reste celui d'Ollama (`qwen3-embedding:4b-q8_0`),
calculé par le CPU : tout est local et gratuit, et les vecteurs ne changent pas.

| Service | Port | Modèle | Mémoire mesurée (RTX 5070) |
|---|---|---|---|
| `vllm-ocr` | 8001 | `zai-org/GLM-OCR` | 4,3 Go |
| `vllm-description` | 8002 | `Qwen/Qwen3-4B-AWQ`, sans réflexion | 4,7 Go |

```sh
docker compose -f docker-compose.vllm.yml up -d
```

1. **Ollama sur le CPU.** Les deux instances prennent 9,2 Go : l'embedding Q8 d'Ollama (4,9 Go) ne tient plus sur une
   carte de 12 Go. Sous Windows, un GPU plein ne fait pas d'erreur mais déborde sur la mémoire partagée, et tout ralentit
   (mesuré : 4,9 images/min, requêtes bloquées). Ollama doit donc tourner sur le CPU, **sans changer le nom du modèle
   d'embedding** (un autre nom change la signature des documents et fait tout réindexer) : variable d'environnement
   utilisateur `CUDA_VISIBLE_DEVICES=-1` pour Ollama, puis le redémarrer (quitter Ollama depuis la zone de
   notification et le relancer) :

   ```powershell
   [Environment]::SetEnvironmentVariable("CUDA_VISIBLE_DEVICES", "-1", "User")
   ```

   Vérifier ensuite que `ollama ps` affiche `100% CPU` après une indexation, et `nvidia-smi` au moins 1 Go libre.
   L'application n'envoie pas d'option de placement à Ollama. Les mesures ci-dessous ont été faites avec `num_gpu: 0`
   dans les options de chaque requête `/api/embed`, ce qui donne le même placement mais que l'application ne fait pas.
   Pour revenir à l'embedding sur GPU (sans vLLM), supprimer la variable et redémarrer Ollama.
2. **Fournisseurs.** Dans Administration > Fournisseurs et modèles, un fournisseur « Compatible OpenAI (vLLM, etc.) »
   par instance : `http://127.0.0.1:8001/v1` et `http://127.0.0.1:8002/v1`. Écrire `127.0.0.1`, pas `localhost` : sous
   Windows, WSL peut écouter sur `[::1]` au même port, et `localhost` aboutit alors ailleurs (les requêtes restent sans
   réponse). Les ports ne sont publiés que sur `127.0.0.1` : les instances n'ont pas de clé, et Docker contourne le
   pare-feu de l'hôte. Pour les joindre depuis une autre machine ou un autre réseau Docker, ajouter
   `--api-key <clé>` à leur commande et la même clé dans le fournisseur, plutôt que d'ouvrir les ports. L'URL de
   base se modifie ensuite depuis la fiche du fournisseur. Les modèles viennent de `/v1/models` : cocher « Vision » sur GLM-OCR et « Génération » sur Qwen3, puis
   les choisir dans le pipeline (lecture des images « OCR + description »).
3. **Charge** (`.env` du worker) : `INDEXING_VISION_SLOTS=8` (images lues en même temps : 16 n'apporte rien) et
   `INDEXING_GPU_SLOTS=1` (documents embarqués en même temps : sur le CPU, en ajouter ne fait que partager les mêmes
   cœurs).

Débit mesuré (RTX 5070 12 Go, Ryzen 7 9700X, 50 scans d'archives, images/min) :

| Images lues en même temps | 1 | 4 | 8 | 16 |
|---|---|---|---|---|
| OCR + description vLLM, sans embedding | 35 | 58 | 81 | 80 |
| Chaîne complète, embedding Ollama sur le CPU | | | 11,1 | 10,9 |
| Référence : glm-ocr + gemma3:4b sur Ollama, embedding sur le GPU | 6,7 | | | |

La chaîne complète est limitée par l'embedding sur le CPU (environ 4,4 s par chunk de 2 000 caractères) : le GPU attend.
Description JSON valide sur 50 pages sur 50 ; transcription équivalente à celle de glm-ocr sur Ollama (similarité 0,98
à 1,00 sur les pages de texte). Contrôle de bout en bout dans l'application : 10 pages sur 10 indexées.

Réglages : chaque instance prend ses poids, son cache KV (`--kv-cache-memory`, `VLLM_OCR_KV` et
`VLLM_DESCRIPTION_KV`, 768 Mo par défaut, en FP8) et 1 à 2 Go de plus ; `--gpu-memory-utilization` n'est que le
plafond vérifié au démarrage. `--max-model-len` couvre une image de 1 568 px (environ 2 100 tokens) et sa transcription
(3 000 tokens au plus). Les poids restent dans le volume `bebert-hf-cache`.

**Pause de l'indexation** (Administration > Indexation). « Mettre en pause » met la file BullMQ en pause : les documents
en cours se terminent, les autres attendent, les modèles restent chargés. « Pause et libérer le GPU » attend en plus la
fin des documents en cours, puis décharge les modèles d'Ollama (`keep_alive: 0`, rechargés seuls au premier appel) et
endort les fournisseurs « Compatible OpenAI » locaux avec le mode sommeil de vLLM (`--enable-sleep-mode`, et
`VLLM_SERVER_DEV_MODE=1` pour ses routes `/sleep`, `/wake_up` et `/is_sleeping`, dans `docker-compose.vllm.yml`).
Niveau 1 : les poids passent en RAM et le cache KV est libéré ; mesuré sur GLM-OCR, 3,5 Gio libérés sur 4,5 en 3 s, le
contexte CUDA (environ 1 Go) reste. Le niveau 2 libérerait aussi la RAM, mais `/wake_up` ne recharge pas les poids.
Une requête envoyée à une instance endormie reste sans réponse ou arrête son moteur : jusqu'à « Reprendre », qui les
réveille avant de relancer la file, les modèles vLLM ne servent pas non plus le chat. Un serveur qui ne sait pas dormir
est signalé, sans faire échouer la pause. Pendant une pause complète, l'application refuse elle-même les appels aux
fournisseurs locaux, et « Reprendre » attend qu'ils répondent. `VLLM_SERVER_DEV_MODE=1` ouvre aussi les routes de
développement de vLLM (`/collective_rpc`, `/reset_*`...) : réservé à la machine de développement, jamais sur le VPS ;
`--allowed-origins '[]'` empêche une page web ouverte dans le navigateur de les appeler.

Une troisième instance, `vllm-embedding` (`Qwen/Qwen3-Embedding-4B` en FP8, 6,7 Go, `--profile embedding`), ne tient pas
sur 12 Go avec les deux autres. Ses vecteurs ne sont pas ceux d'Ollama Q8 ni de DeepInfra : cosinus médian de 0,993,
et 10 % des textes sous le seuil de 0,99 des canaris d'import. Y passer demanderait de tout réembarquer (185 000
chunks/h, contre 89 000 pour Ollama sur le GPU), et un serveur sur DeepInfra refuserait les paquets `.bebert`
produits.

## Pipeline configurable

Les paramètres du pipeline sont stockés dans `PipelineParameters` sous forme de JSON validé avec Zod.

Les étapes configurables sont :

- Import
- Extraction
- Chunking
- Embedding
- Retrieval
- Generation

Les capacités réellement disponibles sont décrites séparément dans `pipelineCapabilities`.

## Sources documentaires

Le modèle prévoit actuellement trois types de sources :

- `LOCAL`
- `GOOGLE_DRIVE`
- `DROPBOX`

L’import local et l’import Google Drive sont fonctionnels. Dropbox est prévu.

### Google Drive

Les fichiers Drive ne sont pas copiés : seuls l’identifiant du fichier (`Document.sourceRef`), ses chunks et ses embeddings sont conservés (`storagePath` reste vide).

- **Import** : le dialogue « Google Drive » parcourt le Drive du compte connecté. Les fichiers et dossiers (récursivement) sélectionnés sont téléchargés en streaming pour calculer leur SHA-256, ce qui détecte les doublons, y compris avec les fichiers locaux.
- **Indexation** : le worker télécharge le fichier dans un dossier temporaire, l’indexe puis le supprime.
- **Visualisation** : « Visualiser » et les sources du chat ouvrent le fichier dans Google Drive.
- **Limites** : les Google Docs, Sheets et Slides natifs ne sont pas supportés ; un dossier importé n’est pas synchronisé (les fichiers ajoutés ensuite ne sont pas suivis) ; un seul compte Google à la fois.

Configuration (une fois) dans la [console Google Cloud](https://console.cloud.google.com) :

1. Créer un projet et activer **Google Drive API**.
2. **Google Auth Platform** : audience Externe (compte Gmail) avec son compte en utilisateur test, niveaux d’accès `openid`, `userinfo.email` et `drive.readonly`.
3. Créer un client OAuth **Application Web** avec l’URI de redirection `http://localhost:3000/api/google-drive/callback` et noter son secret (affiché une seule fois).
4. Renseigner les variables d’environnement :

```env
GOOGLE_CLIENT_ID="xxxx.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="GOCSPX-xxxx"
GOOGLE_REDIRECT_URI="http://localhost:3000/api/google-drive/callback"
# Chiffrement des tokens en base : node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
GOOGLE_TOKEN_ENCRYPTION_KEY="..."
```

Tant que l’application Google est en mode Test, Google invalide la connexion au bout de 7 jours : il faut se reconnecter depuis le dialogue. Publier l’application (sans validation, pour un usage personnel) lève cette limite.

## État du projet

### Fonctionnel

- Import local
- Import et indexation Google Drive
- Stockage persistant
- Gestion des doublons et conflits
- Extraction PDF / TXT / DOCX
- OCR Tesseract (pages PDF sans texte exploitable)
- Indexation des images PNG/JPEG par leur nom et leurs métadonnées textuelles
- Chunking configurable
- Persistance des chunks
- Embeddings
- Qdrant
- Indexation BullMQ
- Progression SSE
- Retrieval documentaire
- Chat avec génération par les fournisseurs de l’instance
- Configuration du pipeline
- Export / import `.bebert` et fournisseurs Ollama local et DeepInfra

### À venir

- Intégration Dropbox
- Nettoyage des anciens vecteurs Qdrant lors des suppressions/réindexations
- Finalisation de certains paramètres de retrieval et génération
- Suppression des dernières configurations IA hard-codées
- Raffinement du suivi d’état des `IndexingJob`

## Export et import (`.bebert`)

Un fichier `.bebert` transporte des documents **déjà indexés** d’une instance ou d’un compte à l’autre : leurs métadonnées, leur texte découpé, leurs vecteurs denses et leurs fichiers. Importés, ils rejoignent la bibliothèque sans extraction, OCR ni embedding. Les vecteurs BM25 sont recalculés par Qdrant à partir du texte.

- **Exporter** : bouton « Exporter » de la page Documents (bibliothèque, un projet ou tout) ou action groupée sur une sélection. Seuls les documents indexés partent. Les fichiers locaux sont toujours inclus ; les fichiers Google Drive au choix, sinon les documents Drive gardent leur lien et s’ouvrent avec le même compte Google. Le fichier se télécharge depuis le dialogue pendant 24 h.
- **Importer** : « Ajouter / Importer » > « Export BebertAI (.bebert) », jusqu’à 10 Go. Tout est vérifié avant la première écriture (archive, sha256, lignes, tailles), puis des phrases témoins (« canaris ») sont encodées de nouveau avec le modèle d’embedding de l’utilisateur : si ses vecteurs diffèrent de ceux du fichier (similarité sous 0,99), l’import est refusé. Les documents déjà présents (même checksum) sont ignorés : réimporter un fichier ne change rien.
- **Format** : archive tar gzip contenant `manifest.json`, `canary.json`, `documents.ndjson`, `chunks.ndjson`, `vectors.f32` (float32, une ligne par chunk) et `files/<sha256>` (voir `src/lib/bundle/format.ts`).

### Indexer en local, chercher sur le web

L’indexation d’un gros corpus peut tourner gratuitement sur une machine avec GPU, puis être transférée sur le serveur web, où les questions sont encodées par un fournisseur qui sert **le même modèle** :

| | Machine locale | Serveur web |
|---|---|---|
| Fournisseur d’embedding | Ollama local (`OLLAMA_URL`) | DeepInfra |
| Modèle | `qwen3-embedding:4b-q8_0` | `Qwen/Qwen3-Embedding-4B` |

Mesuré avec `npm run eval:compat` : similarité 0,999 entre les deux encodages et même qualité de recherche ; environ 70 000 chunks par heure sur une RTX 5070. La variante Q4 d’Ollama est trop éloignée et serait refusée par les canaris. L’instruction de requête de Qwen3 est ajoutée par l’application, quel que soit le fournisseur.

## Philosophie du projet

Bebert AI privilégie une architecture simple et progressive.
Le projet évite volontairement les couches d’abstraction inutiles : pas de Repository ou Service générique lorsque Prisma et les fonctions métier existantes suffisent.
Les responsabilités sont séparées entre interface utilisateur, orchestration, logique métier, accès aux données, traitement documentaire et infrastructure IA.
L’objectif est de conserver une application locale fiable et facile à maintenir tout en permettant au moteur RAG d’évoluer progressivement.

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE.txt) file for details.

## Contacts

- **Auteur :** Victor Barrey
- **GitHub :** [@vbarrey](https://github.com/vbarrey)
- **Projet :** [Bebert AI](https://github.com/vbarrey/bebertAI)