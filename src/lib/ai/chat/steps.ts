// Shared by the engine (server) and the chat UI: keep it free of server imports.
export const CHAT_STEPS = {
  ANALYZING: "Analyse de la question",
  RETRIEVING: "Récupération des documents pertinents",
  BUILDING_CONTEXT: "Création du contexte de réponse",
  THINKING: "Réflexion",
  SEARCHING: "Recherche",
  SEARCHING_IMAGES: "Recherche d'images",
  LISTING: "Liste des documents",
  READING: "Lecture",
  // validate_block, and get_block_spec labelled « Mise en page « <bloc> » ».
  LAYOUT: "Mise en page",
  // view_file, labelled « A regardé <nom> ».
  VIEWING: "Lecture d'un fichier joint",
  // The chat's own: words arriving, no step from the server since.
  WRITING: "Rédaction",
} as const;

export type ChatStepKey = keyof typeof CHAT_STEPS;
// label: what the step is about, e.g. « Recherche « contrat Dupont » », « 3 documents lus ».
// deep: a tool step from the 5th round on, a question that needs a longer search (Bebert thinks with gears turning above his head).
export type ChatStep = { key: ChatStepKey; label?: string; deep?: boolean };

export function chatStepLabel(step: ChatStep): string {
  return step.label ?? CHAT_STEPS[step.key];
}
