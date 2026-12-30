import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";
import { ReactNode } from "react";

import { AdminNav } from "@/components/admin/AdminNav";
import { requireAdmin } from "@/lib/session";

export default async function AdminLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  await requireAdmin();

  return (
    <div className="flex h-full flex-col">
      {/* Phone: tabs above the page instead of the side panel. */}
      <AdminNav className="flex gap-2 space-y-0 overflow-x-auto border-b p-3 [scrollbar-width:none] md:hidden [&>a]:shrink-0 [&>a]:whitespace-nowrap" />

      {/* The panels set their display inline: only an important rule hides the side one. */}
      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1 max-md:[&>[data-slot=resizable-panel]:first-child]:hidden!">
        <ResizablePanel defaultSize="15%" className="p-4">
          <div className="mb-6 px-2">
            <h2 className="font-semibold">Administration</h2>
          </div>

          <AdminNav />
        </ResizablePanel>
        <ResizableHandle withHandle={true} className="hidden md:flex" />

        {/* Relative: the hidden native inputs of the Radix fields (absolute) of the admin forms stay inside its scroll. */}
        <ResizablePanel className="relative flex-1">{children}</ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
