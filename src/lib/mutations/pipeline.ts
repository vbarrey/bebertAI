"use server";

import { revalidatePath } from "next/cache";

import type { PipelineParameters } from "@/lib/pipeline/parameters";
import { updatePipelineParameters } from "@/lib/pipeline/runtime";
import { requireAdmin } from "@/lib/session";

/**
 * The parameters saved, or why they were refused; `warning` when old vectors could not be deleted. Any value can be
 * sent to a server action: they are validated by updatePipelineParameters.
 */
export async function savePipelineParameters(
  parameters: unknown,
): Promise<{ parameters: PipelineParameters; warning?: string } | { error: string }> {
  await requireAdmin();

  try {
    const { parameters: saved, collectionsLeft, imagesToReindex, imagesReadOtherwise, imageReadingChanged } = await updatePipelineParameters(parameters);
    // The setup warning, in the layout of every page, reads the pipeline: shown again from the steps saved.
    revalidatePath("/", "layout");
    if (imageReadingChanged) {
      return {
        parameters: saved,
        warning: [
          "Lecture des images enregistrée : changer de méthode ou de modèle ne relit aucune image déjà lue, seul le bouton « Relire toutes les images » (Administration > Indexation) le fait.",
          imagesToReindex > 0 && `${imagesToReindex} image(s) indexée(s) sans lecture seront lues à la prochaine réindexation (Administration > Indexation), en restant cherchables d'ici là.`,
          imagesReadOtherwise > 0 && `${imagesReadOtherwise} image(s) sont lues par une autre méthode.`,
        ].filter(Boolean).join(" "),
      };
    }
    return collectionsLeft > 0
      ? {
        parameters: saved,
        warning: `Paramètres enregistrés, mais les anciens vecteurs de ${collectionsLeft} utilisateur(s) n'ont pas pu être supprimés (Qdrant) : ils le seront avant la réindexation.`,
      }
      : { parameters: saved };
  } catch (error) {
    // Returned: a thrown error only reaches the browser as a generic message in production.
    return { error: error instanceof Error ? error.message : "Impossible d'enregistrer les paramètres du pipeline." };
  }
}
