import type { Metadata } from "next";

import { IndexingAdmin } from "@/components/admin/indexing/IndexingAdmin";
import { currentChunking, getIndexingOverview, unreadImagesWhere } from "@/lib/queries/admin-indexing";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { getVisionModel } from "@/lib/pipeline/config";
import type { VisionModel } from "@/lib/pipeline/parameters";
import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/session";
import { getIndexingQueue } from "@/lib/queue/indexing";
import { getIndexingPause } from "@/lib/queue/pause";

export const metadata: Metadata = { title: "Indexation" };

// Measured on archive scans: OCR + description on a local 12 GB GPU shared with the embedding (Ollama, glm-ocr and
// qwen3:4b, one image at a time), Claude Haiku. The local figure is to measure again on the models served by vLLM.
const LOCAL_IMAGES_PER_MINUTE = 6;
const REMOTE_SECONDS_PER_IMAGE = 6;
const PAUSE_READ_TIMEOUT_MS = 3000;

/** How long, and how much, reading `count` images again takes, in words for the admin. */
function readingEstimate(count: number, vision: VisionModel | undefined): string {
  if (!vision || count === 0) return "";
  const local = vision.providerType === "OLLAMA_LOCAL" && (!vision.description || vision.description.providerType === "OLLAMA_LOCAL");
  const minutes = local ? count / LOCAL_IMAGES_PER_MINUTE : count * REMOTE_SECONDS_PER_IMAGE / env.INDEXING_VISION_SLOTS / 60;
  const duration = minutes < 60 ? `${Math.max(1, Math.round(minutes))} min` : `${(minutes / 60).toFixed(1).replace(".", ",")} h`;
  return local
    ? `environ ${duration}, gratuit (modèles Ollama locaux)`
    : `environ ${duration}, et un appel payant par image (environ 0,1 ¢ avec Claude Haiku)`;
}

export default async function IndexingAdminPage() {
  await requireAdmin();

  const { parameters } = await getPipelineConfig();
  const vision = await getVisionModel(parameters.extraction);
  const overview = await getIndexingOverview(currentChunking(parameters, vision), unreadImagesWhere(parameters, vision));
  // Redis out of reach (its commands wait for it): the page shows the rest.
  const pause = await Promise.race([
    getIndexingPause(getIndexingQueue()),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), PAUSE_READ_TIMEOUT_MS)),
  ]).catch((error) => {
    console.error("Indexing pause unreadable:", error);
    return null;
  });

  return <IndexingAdmin overview={overview} pause={pause} readingEstimate={readingEstimate(overview.unreadImages, vision)} />;
}
