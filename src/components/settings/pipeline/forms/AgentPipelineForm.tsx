"use client";

import { useState } from "react";

import { SaveButton, type SaveStatus } from "@/components/settings/pipeline/SaveButton";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

import type { PipelineParameters } from "@/lib/pipeline/parameters";

type AgentParameters = PipelineParameters["agent"];

type Props = {
  initialValues: AgentParameters;
  // Names of the enabled models with the "Appel d'outils" capability.
  toolModels: readonly string[];
  onSave: (values: AgentParameters) => Promise<void>;
};

export function AgentPipelineForm({ initialValues, toolModels, onSave }: Props) {
  const [values, setValues] = useState(initialValues);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("saving");
    setError(null);

    try {
      await onSave(values);
      setStatus("success");
    } catch (error) {
      setStatus("error");
      setError(error instanceof Error ? error.message : "Impossible d'enregistrer les paramètres.");
    }
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="pipeline-agent">Mode agent</FieldLabel>

          <FieldDescription>
            Après la recherche, le modèle peut chercher, lister et lire d&apos;autres documents de la conversation
            avant de répondre. Seuls les modèles avec « Appel d&apos;outils » l&apos;utilisent ; les autres gardent la
            recherche classique.
          </FieldDescription>
        </FieldContent>

        <Switch
          id="pipeline-agent"
          checked={values.enabled}
          onCheckedChange={(enabled) => setValues({ ...values, enabled })}
        />
      </Field>

      <Field>
        <FieldLabel htmlFor="pipeline-agent-rounds">Tours d&apos;outils max</FieldLabel>

        <Input
          id="pipeline-agent-rounds"
          type="number"
          min={1}
          max={10}
          step={1}
          disabled={!values.enabled}
          value={values.maxToolRounds}
          onChange={(event) => setValues({ ...values, maxToolRounds: event.target.valueAsNumber })}
        />
      </Field>

      <p className="text-sm text-muted-foreground">
        {toolModels.length > 0
          ? `Modèles avec « Appel d'outils » : ${toolModels.join(", ")}.`
          : "Aucun modèle activé n'a la capacité « Appel d'outils »."}
      </p>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex justify-end">
        <SaveButton status={status} onReset={() => setStatus("idle")} />
      </div>
    </form>
  );
}
