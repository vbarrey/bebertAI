import { PipelineParametersSchema, REINDEX_STEPS, type PipelineParameters } from "@/lib/pipeline/parameters";

// The evaluation searches the index as it is: a variant cannot change how it was made (nor where files are imported).
const FIXED_STEPS: readonly string[] = [...REINDEX_STEPS, "import"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `base` with `overrides` written over it, object by object; a list or a value replaces the base's. */
export function deepMerge(base: unknown, overrides: unknown): unknown {
  if (!isObject(base) || !isObject(overrides)) return overrides;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overrides)) merged[key] = deepMerge(base[key], value);
  return merged;
}

/**
 * The pipeline of a variant: the JSON the admin typed (part of the pipeline parameters, e.g.
 * {"retrieval": {"topK": 8}}) over the saved pipeline, checked like a saved one. An error in words otherwise.
 */
export function applyOverrides(pipeline: PipelineParameters, json: string): { overrides: Record<string, unknown>; parameters: PipelineParameters } | { error: string } {
  let overrides: unknown = {};
  if (json.trim()) {
    try {
      overrides = JSON.parse(json);
    } catch {
      return { error: "Les modifications ne sont pas un JSON valide." };
    }
  }
  if (!isObject(overrides)) return { error: "Les modifications doivent être un objet JSON, par exemple {\"retrieval\": {\"topK\": 8}}." };
  const fixed = Object.keys(overrides).filter((key) => FIXED_STEPS.includes(key));
  if (fixed.length > 0) return { error: `Une variante ne peut pas changer ${fixed.join(", ")} : l'évaluation cherche dans l'index tel qu'il a été construit (réindexer d'abord).` };

  const parsed = PipelineParametersSchema.safeParse(deepMerge(pipeline, overrides));
  if (!parsed.success) {
    return { error: `Paramètres invalides : ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")} : ${issue.message}`).join(" ; ")}` };
  }
  return { overrides, parameters: parsed.data };
}
