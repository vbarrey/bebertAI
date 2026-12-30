import type { Metadata } from "next";
import { getProvidersWithModels } from "@/lib/queries/aiProvider";

import { ProvidersSettings } from "@/components/settings/providers/providers-settings";
import { requireAdmin } from "@/lib/session";
import { env } from "@/lib/env";

export const metadata: Metadata = { title: "Fournisseurs et modèles" };

export default async function AISettingsPage() {
  await requireAdmin();
  const providers = await getProvidersWithModels();

  return <ProvidersSettings providers={providers} ollamaLocal={Boolean(env.OLLAMA_URL)} />;
}