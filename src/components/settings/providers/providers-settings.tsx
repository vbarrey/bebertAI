"use client";

import { useState } from "react";

import { Provider } from "@/types/augmented-prisma";

import { ProviderCarousel } from "./provider-carousel";
import { ProviderDetails } from "./provider-details";
import { ScrollArea } from "@/components/ui/scroll-area";

type AISettingsProps = {
  providers: Provider[];
  // Ollama local can be added: OLLAMA_URL is set on this server.
  ollamaLocal: boolean;
};

export function ProvidersSettings({ providers, ollamaLocal }: AISettingsProps) {
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(
    providers[0]?.id ?? null,
  );

  // The first one once the selected provider is deleted.
  const selectedProvider =
    providers.find((provider) => provider.id === selectedProviderId) ?? providers[0] ?? null;

  return (
    // Phone: the whole page scrolls, the providers with it, instead of staying over a third of the screen.
    <div className="flex h-full min-w-0 flex-col max-md:overflow-y-auto">
      <p className="border-b px-4 py-3 text-sm text-muted-foreground md:px-8">
        Les fournisseurs et modèles activés ici sont proposés à tous les utilisateurs ; les clés API sont celles de
        l&apos;instance.
      </p>

      <ProviderCarousel
        providers={providers}
        selectedProviderId={selectedProviderId}
        onSelectProvider={setSelectedProviderId}
        ollamaLocal={ollamaLocal}
      />

      <ScrollArea className="min-h-0 flex-1 max-md:flex-none">
        {selectedProvider ? (
          // Keyed: the details of another provider start from its own state.
          <ProviderDetails key={selectedProvider.id} provider={selectedProvider} />
        ) : (
          <EmptyProviderState />
        )}
      </ScrollArea>
    </div>
  );
}

function EmptyProviderState() {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="text-center">
        <h2 className="font-medium">Aucun fournisseur sélectionné</h2>

        <p className="mt-1 text-sm text-muted-foreground">
          Sélectionnez ou ajoutez un fournisseur pour commencer.
        </p>
      </div>
    </div>
  );
}
