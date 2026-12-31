"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Brackets,
  FileDown,
  MessageCircleCheck,
  Pickaxe,
  Radar,
  Scissors,
  TriangleAlert,
} from "lucide-react";

import { PipelineCardList } from "./PipelineCardList";
import { PipelineEdges } from "./PipelineEdges";
import { PipelineCapabilities } from "./PipelineCapabilities";

import { ImportPipelineForm } from "./forms/ImportPipelineForm";
import { ExtractionPipelineForm } from "./forms/ExtractionPipelineForm";
import { ChunkingPipelineForm } from "./forms/ChunkingPipelineForm";
import { EmbeddingPipelineForm } from "./forms/EmbeddingPipelineForm";
import { RetrievalPipelineForm } from "./forms/RetrievalPipelineForm";
import { GenerationPipelineForm } from "./forms/GenerationPipelineForm";
import { AgentPipelineForm } from "./forms/AgentPipelineForm";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import type { PipelineConfig } from "@/lib/pipeline/config";
import { savePipelineParameters } from "@/lib/mutations/pipeline";
import { requiresReindex, type PipelineParameters } from "@/lib/pipeline/parameters";

import type { PipelineItem } from "./types";
import { cn } from "@/lib/utils";

type Provider = {
  id: string;
  name: string;
  models: {
    id: string;
    name: string;
    displayName: string | null;
  }[];
};

type Props = {
  initialConfig: PipelineConfig;
  // The models able to answer (generation, translation) and the ones able to embed.
  generationProviders: readonly Provider[];
  embeddingProviders: readonly Provider[];
  // The models able to rerank, and the ones able to call tools (agent mode).
  rerankProviders: readonly Provider[];
  toolProviders: readonly Provider[];
  // The models able to read images.
  visionProviders: readonly Provider[];
  ocrLanguages: readonly string[];
  // Documents of every user to index again after an extraction, chunking or embedding change.
  indexedDocuments: number;
};

export function PipelineSettings({
  initialConfig, generationProviders, embeddingProviders, rerankProviders, toolProviders, visionProviders, ocrLanguages, indexedDocuments,
}: Props) {
  const router = useRouter();
  const [parameters, setParameters] = useState(initialConfig.parameters);

  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);

  // Resolves the pending save with the answer of the reindex confirmation dialog.
  const [confirmReindex, setConfirmReindex] = useState<((confirmed: boolean) => void) | null>(null);

  const someExpanded = expandedCardId !== null;
  // Answering models only: an embedding model may report tools too.
  const toolModelIds = new Set(toolProviders.flatMap((provider) => provider.models.map((model) => model.id)));

  async function updateStep<K extends keyof PipelineParameters>(
    step: K,
    values: PipelineParameters[K],
  ) {
    const nextParameters = {
      ...parameters,
      [step]: values,
    } as PipelineParameters;

    const reindex = requiresReindex(parameters, nextParameters);

    if (reindex) {
      const confirmed = await new Promise<boolean>((resolve) => setConfirmReindex(() => resolve));
      setConfirmReindex(null);

      if (!confirmed) {
        throw new Error("Enregistrement annulé.");
      }
    }

    // A server action: called like a function, run on the server.
    const result = await savePipelineParameters(nextParameters);

    if ("error" in result) {
      throw new Error(result.error);
    }

    setParameters(result.parameters);
    if ("warning" in result && result.warning) toast.warning(result.warning);

    // Nothing is indexed again on its own: the admin starts it from the indexing page.
    if (reindex) {
      router.push("/admin/indexation");
    }
  }

  // Shown under the forms of the steps listed in REINDEX_STEPS.
  const reindexNotice = (
    <p className="flex items-start gap-2 rounded-md border border-signal bg-signal/15 p-3 text-sm">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      Modifier les paramètres de cette étape nécessite de réindexer les documents de tous les utilisateurs.
    </p>
  );

  const items: PipelineItem[] = [
    {
      id: "01-Importation",
      title: "Importation",
      description:
        "Gère l'importation des documents dans l'application et les types pris en charge.",
      icon: FileDown,
      position: {
        x: 18,
        y: 16.66,
      },
      content: (
        <div className="space-y-6">
          <section>
            <ImportPipelineForm
              initialValues={parameters.import}
              onSave={(values) => updateStep("import", values)}
            />
          </section>

          <PipelineCapabilities
            capabilities={[
              {
                label: "Formats pris en charge",
                values: initialConfig.capabilities.import.supportedFormat,
              },
            ]}
          />
        </div>
      ),
    },

    {
      id: "02-Extraction",
      title: "Extraction",
      description: "Extrait le texte des documents.",
      icon: Pickaxe,
      position: {
        x: 50,
        y: 16.66,
      },
      content: (
        <div className="space-y-6">
          <section>
            <ExtractionPipelineForm
              initialValues={parameters.extraction}
              ocrLanguages={ocrLanguages}
              visionProviders={visionProviders}
              descriptionProviders={generationProviders}
              onSave={(values) => updateStep("extraction", values)}
            />
          </section>

          {reindexNotice}

          <PipelineCapabilities
            capabilities={[
              {
                label: "Extracteurs disponibles",
                values: initialConfig.capabilities.extraction.extractors,
              },
              {
                label: "Langues OCR installées",
                values: ocrLanguages,
              },
            ]}
          />
        </div>
      ),
    },

    {
      id: "03-Découpage",
      title: "Découpage",
      description:
        "Découpe le contenu extrait des documents en morceaux contextuels et adaptés au modèle de vectorisation (embedding).",
      icon: Scissors,
      position: {
        x: 82,
        y: 16.66,
      },
      content: (
        <div className="space-y-6">
          <section>
            <ChunkingPipelineForm
              initialValues={parameters.chunking}
              onSave={(values) => updateStep("chunking", values)}
            />
          </section>

          {reindexNotice}

          <PipelineCapabilities
            capabilities={[
              {
                label: "Stratégies implémentées",
                values: initialConfig.capabilities.chunking.strategies,
              },
            ]}
          />
        </div>
      ),
    },

    {
      id: "04-Vectorisation",
      title: "Vectorisation",
      description:
        "Vectorise les morceaux de documents et les questions utilisateur avec le même modèle pour pouvoir les comparer.",
      icon: Brackets,
      position: {
        x: 50,
        y: 50,
      },
      content: (
        <div className="space-y-6">
          <EmbeddingPipelineForm
            initialValues={parameters.embedding}
            providers={embeddingProviders}
            onSave={(values) => updateStep("embedding", values)}
          />

          {reindexNotice}
        </div>
      ),
    },

    {
      id: "05-Récupération",
      title: "Récupération",
      description:
        "Retrouve, filtre et réordonne les vecteurs liés à celui généré pour la question utilisateur.",
      icon: Radar,
      position: {
        x: 18,
        y: 83.33,
      },
      content: (
        <div>
          <RetrievalPipelineForm
            initialValues={parameters.retrieval}
            providers={generationProviders}
            rerankProviders={rerankProviders}
            onSave={(values) => updateStep("retrieval", values)}
          />
        </div>
      ),
    },

    {
      id: "06-Génération",
      title: "Génération",
      description:
        "Génère une réponse adaptée à l'utilisateur en utilisant si nécessaire les sources obtenues.",
      icon: MessageCircleCheck,
      position: {
        x: 82,
        y: 83.33,
      },
      content: (
        <div className="space-y-8">
          <GenerationPipelineForm
            initialValues={parameters.generation}
            providers={generationProviders}
            onSave={(values) => updateStep("generation", values)}
          />

          <AgentPipelineForm
            initialValues={parameters.agent}
            toolModels={generationProviders.flatMap((provider) => provider.models
              .filter((model) => toolModelIds.has(model.id))
              .map((model) => model.displayName ?? model.name))}
            onSave={(values) => updateStep("agent", values)}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="container flex w-full flex-col p-4">
      <h2 className="mb-4 text-xl">Pipeline</h2>

      <div className="flex w-full flex-col gap-3 md:relative md:block md:h-[80vh]">
        <PipelineEdges someExpanded={someExpanded} />

        <div
          className={cn(
            someExpanded ? "z-15 hidden size-full cursor-pointer md:block" : "hidden",
          )}
          onClick={() => setExpandedCardId(null)}
        />

        <PipelineCardList
          items={items}
          expandedCardId={expandedCardId}
          setExpandedCardId={setExpandedCardId}
        />
      </div>

      <AlertDialog
        open={confirmReindex !== null}
        onOpenChange={(open) => !open && confirmReindex?.(false)}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-signal text-signal-foreground">
              <TriangleAlert />
            </AlertDialogMedia>

            <AlertDialogTitle>
              Réindexation nécessaire
            </AlertDialogTitle>

            <AlertDialogDescription>
              Ce changement supprime les vecteurs de tous les utilisateurs : leurs documents
              indexés ({indexedDocuments}) devront être relus et réindexés,
              et ne seront plus utilisés par le chat d&apos;ici là. La réindexation se lance ensuite
              depuis la page Indexation.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <AlertDialogFooter>
            <AlertDialogCancel>
              Annuler
            </AlertDialogCancel>

            {/* Its onClick runs before the dialog closes, so the save resolves as confirmed. */}
            <AlertDialogAction onClick={() => confirmReindex?.(true)}>
              Enregistrer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
