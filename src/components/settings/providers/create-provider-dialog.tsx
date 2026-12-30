"use client";

import { useState } from "react";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import type { ApiKeyProviderType } from "@/lib/mutations/aiProvider";

import { ProviderTypeSelector, providerTypes } from "./provider-type-selector";
import { ApiKeyProviderForm } from "./provider-form/api-key-provider";

export function CreateProviderDialog({ ollamaLocal }: { ollamaLocal: boolean }) {
  const [open, setOpen] = useState(false);
  const [selectedType, setSelectedType] = useState<ApiKeyProviderType | null>(null);

  function handleOpenChange(open: boolean) {
    setOpen(open);

    if (!open) {
      setSelectedType(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button className="w-full" variant="outline">
          <Plus className="size-4" />
          Ajouter un fournisseur
        </Button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {selectedType
              ? `Configurer ${providerTypes.find((provider) => provider.type === selectedType)?.name ?? selectedType}`
              : "Ajouter un fournisseur"}
          </DialogTitle>

          <DialogDescription>
            {selectedType
              ? "Configurez le fournisseur de l'instance."
              : "Choisissez le type de fournisseur à ajouter."}
          </DialogDescription>
        </DialogHeader>

        {selectedType === null ? (
          <ProviderTypeSelector onSelect={setSelectedType} ollamaLocal={ollamaLocal} />
        ) : (
          <ApiKeyProviderForm
            type={selectedType}
            onBack={() => setSelectedType(null)}
            onSuccess={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
