# Évaluation du système — conception

## Pourquoi

Les réglages du RAG (top-k, reranker, agent, prompts, blocs) se décident aujourd'hui au ressenti ou sur deux scripts
(`scripts/eval-retrieval`) qui ne mesurent que la récupération et les sources citées, sur 61 PDF techniques. But : un
processus standard, piloté depuis l'administration, qui mesure sur un sous-ensemble fixe des archives WW2 :

1. la récupération des documents ;
2. la pertinence des appels d'outils ;
3. la pertinence de la mise en page (blocs) ;
4. la pertinence et la qualité des réponses ;

puis qui aide à améliorer paramètres, prompt et outils en comparant des variantes sur les mêmes questions.

## Décisions

- Un onglet **Évaluation** dans l'administration (`/admin/evaluation`), admin seulement.
- Pas d'outil externe (Ragas, DeepEval, Promptfoo, Langfuse…) : nos mesures (outil attendu, bloc valide, zoom localisé)
  sont propres à BebertAI, le moteur est en TypeScript, et aucun document ne part chez un tiers de plus
  (seuls Anthropic et DeepInfra).
- **Juge et rédacteur des questions : Claude Opus 5.5** (`claude-opus-5-5`), par le fournisseur Anthropic de l'instance.
- **Corpus : 300 documents** d'une source (par défaut « Documents et photos de la seconde guerre mondiale »), dans le
  plus de dossiers possible.
- **Recherche limitée au corpus** : un projet « Évaluation : <nom> » dont la portée est la sélection des 300 documents.
  Les scores ne bougent pas quand la bibliothèque change. Le projet est aussi ouvrable à la main.
- **150 questions** : 100 isolées, 50 conversations de 2 ou 3 tours (relances).
- **Relecture humaine** : chaque question est à valider, corriger ou écarter avant la première évaluation.
- **40 questions de contrôle** tirées au hasard, jamais utilisées pour choisir une variante, seulement pour la confirmer.

## Corpus

Les documents de la source sont des scans JPEG lus par le modèle de vision : un dossier feuille (`sourcePath`) est un
dossier d'archive (par exemple `RH 8/2660 Boîte de vitesses…`), un document en est une page. Une page par dossier
empêcherait les questions de synthèse, de chronologie et les relances : on tire donc **100 dossiers × 3 pages**.

- Candidats : documents PROCESSED de la source, non vides (`emptyContent` pas vrai), avec au moins un chunk.
- Dossiers répartis sur l'arborescence : mélangés (graine), puis pris à tour de rôle par branche (les 3 premiers
  niveaux sous la source), pour ne pas tirer 100 dossiers d'une même série.
- 3 pages par dossier, au hasard ; un dossier plus petit donne ce qu'il a, et d'autres dossiers complètent jusqu'à 300.

## Jeu de questions

Répartition (150) :

| Catégorie | Nombre | Ce qu'elle éprouve | Attendus typiques |
|---|---|---|---|
| Fait précis | 30 | une date, un nom, un chiffre sur une page | document, zoom possible |
| Question vague | 20 | mots courants, sans les termes du document | document |
| Synthèse | 15 | plusieurs pages d'un dossier | documents, list/read_document |
| Chronologie | 15 | 3 dates ou plus | timeline |
| Images | 10 | « montre-moi… » | search_image, gallery |
| Sans réponse | 10 | sujet absent du corpus | aucun document, le dire en une phrase |
| Conversation | 50 | 2 ou 3 tours, relances (« et lui ? », « pourquoi ? ») | par tour |

Chaque question est un ou plusieurs **tours** : `{ question, reference, documentIds, tools, block }`.

- `reference` : la réponse attendue, courte, tirée des pages.
- `documentIds` : les pages qui la portent (vide pour « sans réponse »).
- `tools` : les outils qu'une bonne réponse appelle (souvent aucun : le premier passage suffit).
- `block` : le bloc attendu (`timeline`, `page_zoom`, `gallery`…), ou `null` si aucun n'est imposé.

Génération : pour chaque question, Opus 5.5 reçoit les 3 pages d'un dossier (texte lu par la vision, nom et chemin) et
la catégorie, et rend un JSON (sortie structurée). Il peut refuser un dossier inexploitable : on passe au suivant.
Pour « sans réponse », il reçoit la liste des dossiers du corpus et invente une question d'archives WW2 hors de ces
sujets. Les identifiants rendus sont vérifiés (pages du dossier donné seulement).

Relecture : chaque question est *à relire*, *validée* ou *écartée* ; on peut corriger question et référence de chaque
tour. Le jeu n'est pas figé (une évaluation révèle souvent une question mal posée) : chaque résultat garde les tours tels
qu'ils ont été posés, et une comparaison ne porte que sur les questions posées à l'identique des deux côtés.

Coût : environ 170 appels d'Opus sur ~5 000 tokens, quelques dollars.

## Évaluations (PR 2)

- Lancées dans le worker, avec le pipeline actuel ou une variante (surcharge JSON des paramètres, prompt système
  compris), sur tout le jeu validé, les questions de travail, les questions de contrôle ou un échantillon rapide.
- Chaque tour passe par `generateAssistantResponse` (reformulation, recherche, agent, blocs), avec une conversation
  temporaire du projet ; les tours précédents d'une conversation sont ceux que le système a réellement répondus.
- Trace gardée : extraits du premier passage, appels d'outils (nom, entrée), sources, texte final, temps, tokens.

| Niveau | Mesure automatique | Jugement d'Opus 5.5 (1 à 5, avec justification) |
|---|---|---|
| Récupération | document attendu dans les extraits, rang, MRR, rappel | — |
| Outils | outils attendus appelés, appels inutiles ou répétés, tours | pertinence des appels |
| Mise en page | blocs valides, type attendu présent, zoom localisé | bloc justifié, titre honnête, pas de répétition |
| Réponse | citations présentes et vers des extraits existants, style (emoji, introduction) | fidélité aux extraits, exactitude / référence, complétude |

Coût estimé d'une évaluation complète : ~30 $ de réponses (Sonnet, ~200 réponses avec outils) + ~15 $ de jugement.
Un lancement rapide sur 40 questions : ~12 $.

## Boucle d'amélioration (PR 3)

- Comparaison de deux évaluations : écarts par niveau, questions gagnées et perdues.
- « Proposer une amélioration » : Opus 5.5 reçoit les pires résultats (avec les justifications) et la configuration,
  et propose une variante (paramètres ou prompt système) avec sa raison.
- La variante est mesurée sur les 110 questions de travail, confirmée sur les 40 de contrôle, et appliquée au pipeline
  seulement si elle fait mieux.
- Les consignes écrites dans le code (`ANSWER_STYLE`, `BLOCK_INSTRUCTIONS`, descriptions d'outils) changent par PR,
  mesurées avec le même outil.

## Hors champ

- Réindexer le corpus seul pour tester un autre découpage (le découpage est celui de toute l'instance).
- Export du jeu de questions vers une autre instance (prod).
