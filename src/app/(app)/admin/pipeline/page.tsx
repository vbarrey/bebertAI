import type { Metadata } from "next";
import { connection } from "next/server";

import { PipelineSettings } from "@/components/settings/pipeline/PipelineSettings";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { countIndexedDocuments } from "@/lib/queries/admin-indexing";
import { getEnableProvidersWithModels } from "@/lib/queries/aiProvider";
import { listInstalledOcrLanguages } from "@/lib/rag/indexing/ocr";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Pipeline" };

export default async function PipelineSettingsPage() {
  await requireAdmin();

  // Rendered per request: installed OCR languages can change without a rebuild.
  await connection();

  const [pipelineConfig, generationProviders, embeddingProviders, rerankProviders, toolProviders, visionProviders, ocrLanguages, indexedDocuments] = await Promise.all([
    getPipelineConfig(),
    // Like the chat model selector: the disabled providers and models are not offered, and each step only offers
    // the models able to do it.
    getEnableProvidersWithModels("GENERATION"),
    getEnableProvidersWithModels("EMBEDDING"),
    getEnableProvidersWithModels("RERANKING"),
    getEnableProvidersWithModels("TOOLS"),
    getEnableProvidersWithModels("VISION"),
    // No Tesseract: the form says so instead of failing the page.
    listInstalledOcrLanguages().catch(() => []),
    countIndexedDocuments(),
  ]);

  return (
    <PipelineSettings
      initialConfig={pipelineConfig}
      generationProviders={generationProviders}
      embeddingProviders={embeddingProviders}
      rerankProviders={rerankProviders}
      toolProviders={toolProviders}
      visionProviders={visionProviders}
      ocrLanguages={ocrLanguages}
      indexedDocuments={indexedDocuments}
    />
  );
}