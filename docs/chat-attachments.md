# Pièces jointes du chat : contrat serveur / interface

Branche serveur : `feat/chat-attachments-server`. Toute évolution du contrat passe par ce fichier.

## Règles

- Formats, vérifiés par le contenu (octets magiques), jamais par l'extension ni le type annoncé :
  - images : PNG, JPEG, WebP, GIF (première image seulement) ;
  - documents : PDF, DOCX, TXT (texte UTF-8 sans octet nul).
- 5 fichiers au plus par message, 10 Mo au plus par fichier, requête de 51 Mo au plus, et 22 Mo au plus pour les
  fichiers du message une fois préparés (images réduites) : en base64, ils restent sous les 32 Mo par requête
  d'Anthropic.
- Images de 50 millions de pixels au plus ; DOCX de 50 Mo au plus une fois réellement décompressé (compté en décompressant, pas d'après les tailles annoncées).
- Les images sont réduites à 1568 px au plus sur le grand côté et réencodées : JPEG reste JPEG, PNG/WebP/GIF
  deviennent PNG. Le `mime`, la `size`, `width` et `height` renvoyés sont ceux du fichier stocké.
- Le modèle de la conversation doit avoir la capacité `VISION` pour les images, `DOCUMENTS` pour les PDF/DOCX/TXT.
  Le serveur refuse sinon (voir les erreurs), même si l'UI grise déjà le bouton.
- Destination (`destination`) :
  - `conversation` (défaut) : le fichier n'existe que dans la conversation ;
  - `project` : seulement dans une conversation de projet ; crée EN PLUS un document du projet, indexé ;
  - `library` : crée EN PLUS un document de la bibliothèque, indexé.
  Dans tous les cas le fichier part au modèle avec le message. Un document identique (même contenu) déjà présent
  chez l'utilisateur n'est pas recréé : la pièce jointe pointe vers lui (et, pour `project`, il rejoint la sélection
  du projet). Pour `library`, s'il appartient déjà à un projet, il y reste : il n'apparaît pas dans la bibliothèque.

## Capacités du modèle (données des modèles envoyées à l'UI)

`ChatModelOption` (`src/lib/queries/chat-models.ts`, liste passée à `<Chat providersModels>`) gagne deux booléens :

```ts
type ChatModelOption = {
  id: string; name: string; displayName: string | null; description: string | null; favorite: boolean;
  acceptsImages: boolean;    // capacité VISION
  acceptsDocuments: boolean; // capacité DOCUMENTS (nouvelle ; Anthropic à la synchronisation, cochable par l'admin)
};
```

## Envoi : `POST /api/chat`

Même route que le chat actuel. Le JSON `{ conversationId, message }` marche toujours (sans fichier).
Avec des fichiers : `multipart/form-data` :

| champ            | valeur                                                         |
|------------------|----------------------------------------------------------------|
| `conversationId` | identifiant de la conversation (à l'utilisateur)               |
| `message`        | texte de la question ; peut être vide s'il y a des fichiers    |
| `destination`    | `conversation` (défaut) \| `project` \| `library`              |
| `files`          | 0 à 5 fichiers (champ répété)                                  |

Erreurs AVANT le flux (rien n'est enregistré), en JSON :

```ts
{ error: string; fichiers?: { fichier: string; erreur: string }[] }
```

| statut | cas                                                                                                 |
|--------|-----------------------------------------------------------------------------------------------------|
| 400    | requête illisible, message et fichiers vides, `destination` inconnue, `project` hors d'un projet, plus de 5 fichiers |
| 401    | pas de session                                                                                      |
| 404    | conversation introuvable (ou d'un autre utilisateur)                                                |
| 411    | multipart sans `Content-Length`                                                                     |
| 413    | requête de plus de 51 Mo                                                                            |
| 422    | au moins un fichier refusé : `fichiers` donne la raison de chacun (les autres ne sont pas envoyés) ; ou les fichiers dépassent 22 Mo au total une fois préparés : `error` le dit, `fichiers` est vide |

Erreurs par fichier (`erreur`) :
- `Format non pris en charge (PNG, JPEG, WebP, GIF, PDF, DOCX, TXT).`
- `Fichier trop volumineux (plus de 10 Mo).`
- `Fichier vide.`
- `Fichier illisible.` (image ou PDF corrompu, ZIP qui n'est pas un DOCX)
- `Image trop grande (plus de 50 millions de pixels).`
- `Document trop volumineux une fois décompressé (plus de 50 Mo).`

Refus de l'ensemble (`error`, 422) : `Les fichiers dépassent 22 Mo au total une fois préparés : envoyez-les en plusieurs messages.`
- `Le modèle de la conversation ne lit pas les images.`
- `Le modèle de la conversation ne lit pas les documents.`

Succès : le flux NDJSON habituel (`application/x-ndjson`). Si le message a des pièces jointes, le PREMIER événement
est :

```ts
{ type: "attachments"; attachments: ChatAttachment[] }
```

puis `step`, `sources`, `content`… comme aujourd'hui. Les étapes de l'agent gagnent la clé `VIEWING`, libellé
`A regardé <nom>` (outil `voir_fichier`) ; libellé par défaut « Lecture d'un fichier joint ».

## Forme d'une pièce jointe : `ChatAttachment` (`src/types/chat.ts`)

Dans l'événement ci-dessus et dans `ChatMessage.attachments` (messages chargés par `getConversationWithMessages`,
tableau vide si aucune) :

```ts
type ChatAttachment = {
  id: string;                 // "att_…"
  kind: "image" | "document";
  mime: string;               // image/png, image/jpeg, application/pdf, application/vnd.openxmlformats-officedocument.wordprocessingml.document, text/plain
  name: string;               // nom d'origine (nettoyé), à afficher avec <TruncatedText>
  size: number;               // octets stockés
  width: number | null;       // images
  height: number | null;      // images
  pages: number | null;       // PDF
  destination: "conversation" | "project" | "library";
  documentId: string | null;  // document créé ou retrouvé pour project/library (null sinon ou si sa création a échoué)
  url: string;                // "/api/attachments/<id>"
};
```

## Lecture : `GET /api/attachments/<id>`

Fichier de la pièce jointe, pour la vignette ou le téléchargement. Seulement à son propriétaire (404 sinon).
En-têtes : `Content-Type` = `mime`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline` pour les images,
`attachment` pour les documents, `Cache-Control: private, max-age=3600`.

## Historique et modèle

- Au message où ils sont joints : images en blocs image ; PDF en bloc document (Anthropic) ou en texte extrait
  ailleurs ; DOCX/TXT en texte encadré `<document nom="…">…</document>` (donnée non fiable, comme les extraits).
- Aux messages suivants, le fichier est remplacé par une trace :
  `[Fichier joint : photo.jpg, id att_xxx, image 1568×1045]`, `[Fichier joint : devis.pdf, id att_xxx, document PDF, 12 pages]`.
- Mode agent : l'outil `voir_fichier { id }` redonne au modèle une pièce jointe de CETTE conversation.

## Suppression

Les pièces jointes (lignes et fichiers) partent avec leur message et leur conversation. « Régénérer » supprime la
dernière question avec ses pièces jointes : la question est renvoyée sans elles (l'UI peut avertir ou griser).
Les documents créés pour `project`/`library` restent : ce sont des documents normaux.

## Export `.bebert`

Les conversations ne sont pas exportées : leurs pièces jointes non plus.
