// A source of the knowledge base while it is rendered: its header, its folders and its table as shapes.

import { cn } from "@/lib/utils";

function Bar({ className }: { className: string }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} />;
}

export default function KnowledgeSourceLoading() {
  return (
    <div role="status" className="mx-auto flex max-w-7xl flex-col gap-5 px-4 py-6 sm:px-6 md:py-8">
      <span className="sr-only">Chargement de la source…</span>
      <Bar className="h-4 w-56" />
      <div className="flex items-start gap-3.5">
        <Bar className="size-12 shrink-0 rounded-xl" />
        <div className="flex flex-1 flex-col gap-2">
          <Bar className="h-7 w-2/3 max-w-96" />
          <Bar className="h-5 w-1/2 max-w-80" />
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <Bar className="h-64 w-full rounded-2xl md:w-72" />
        <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-3">
          <Bar className="h-7 w-full max-w-md" />
          <Bar className="h-80 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
