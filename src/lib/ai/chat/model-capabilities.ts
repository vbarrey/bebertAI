import "server-only";

import type { Capability } from "@prisma/client";

import { prisma } from "@/lib/prisma";

// Set at synchronization from what the provider reports, then checked or unchecked by an admin.
export async function modelHasCapability(
  model: { providerId: string; modelName: string },
  capability: Capability,
): Promise<boolean> {
  const count = await prisma.aIModel.count({
    where: { providerId: model.providerId, name: model.modelName, capabilities: { some: { name: capability } } },
  });
  return count > 0;
}
