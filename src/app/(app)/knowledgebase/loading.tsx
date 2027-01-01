// The knowledge base while it is rendered: the same containers as KnowledgeBase, so that nothing moves when it
// arrives. Only the title and subtitle, which never change, are written out.

import { cn } from "@/lib/utils";

function Bar({ className }: { className: string }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} />;
}

export default function KnowledgeBaseLoading() {
  return (
    <div role="status" className="mx-auto flex max-w-6xl flex-col gap-7 px-4 py-6 sm:px-6 md:py-10">
      <span className="sr-only">Chargement de la base de connaissance…</span>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-heading text-2xl font-semibold sm:text-3xl">Base de connaissance</h1>
          <p className="text-sm text-muted-foreground sm:text-base">
            Ce que Bebert sait, et d&apos;où ça vient. Les dossiers Drive se mettent à jour tout seuls.
          </p>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <Bar className="h-8 flex-1 sm:w-64 sm:flex-none" />
          <Bar className="h-8 w-24" />
          <Bar className="h-8 w-40" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2 rounded-2xl border bg-card px-4 py-3.5">
            <Bar className="h-7 w-20" />
            <Bar className="h-4 w-28" />
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-3">
        <Bar className="h-4 w-24" />
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex items-center gap-5 rounded-2xl border bg-card px-5 py-4">
            <Bar className="size-11 shrink-0 rounded-xl" />
            <div className="flex flex-1 flex-col gap-2">
              <Bar className="h-5 w-2/3 max-w-80" />
              <Bar className="h-4 w-1/2 max-w-60" />
              <Bar className="h-1.5 w-full max-w-64" />
            </div>
            <Bar className="hidden h-8 w-36 sm:block" />
          </div>
        ))}
      </div>
    </div>
  );
}
