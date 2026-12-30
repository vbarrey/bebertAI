import { connection } from "next/server";

import { MainLayout } from "@/components/layout/MainLayout"
import { SetupWarning } from "@/components/layout/SetupWarning";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getSetupStatus } from "@/lib/pipeline/setup";
import { getSidebarTree } from "@/lib/queries/conversation"
import { requireUser } from "@/lib/session";

export default async function AppLayout({ children }: Readonly<{ children: React.ReactNode }>){
    // Rendered per request, like every page under it: the build prerenders against an empty database
    // (Dockerfile), and a page prerendered then keeps showing it.
    await connection();

    const user = await requireUser();
    // The setup warning is for the admins, who configure the AI; a user has nothing to do about it.
    const isAdmin = user.role === "admin";

    const [tree, status] = await Promise.all([getSidebarTree(user.id), isAdmin ? getSetupStatus() : null]);

    return (
        // Around the sidebar too: its truncated titles show the full text in a tooltip.
        <TooltipProvider>
            <MainLayout tree={tree} user={user} banner={status && <SetupWarning status={status} />}>
                {children}
            </MainLayout>
        </TooltipProvider>
    )
}
