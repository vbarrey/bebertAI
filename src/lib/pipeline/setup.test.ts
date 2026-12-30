import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-setup-"));
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

// Loaded in before(): the project compiles to CommonJS, without top-level await.
let prisma: typeof import("@/lib/prisma").prisma;
let runtime: typeof import("@/lib/pipeline/runtime");
let setup: typeof import("@/lib/pipeline/setup");
let removal: typeof import("@/lib/ai/provider-removal");

before(async () => {
  ({ prisma } = await import("@/lib/prisma"));
  runtime = await import("@/lib/pipeline/runtime");
  setup = await import("@/lib/pipeline/setup");
  removal = await import("@/lib/ai/provider-removal");
});

after(async () => {
  await prisma.$disconnect();
  rmSync(directory, { recursive: true, force: true });
});

const createProvider = (name: string, models: string[]) => prisma.aIProvider.create({
  data: {
    name, type: "OLLAMA_CLOUD", source: "REMOTE", configuration: { apiKey: "key" },
    models: { create: models.map((model) => ({ name: model })) },
  },
  include: { models: true },
});

// Written directly: updatePipelineParameters would need Qdrant for an embedding change once documents exist.
async function storeParameters(change: (parameters: Awaited<ReturnType<typeof runtime.getPipelineConfig>>["parameters"]) => void) {
  const { parameters } = await runtime.getPipelineConfig();
  change(parameters);
  await prisma.pipelineParameters.update({ where: { id: 1 }, data: { parameters: JSON.stringify(parameters) } });
}

describe("setup status", () => {
  it("a new instance has no provider and both steps unset", async () => {
    const status = await setup.getSetupStatus();
    assert.equal(status.providerCount, 0);
    assert.match(status.generation!, /Pipeline non configuré/);
    assert.match(status.embedding!, /Pipeline non configuré/);
    assert.equal(setup.isSetupComplete(status), false);
  });

  it("is complete once both steps are on usable models", async () => {
    const provider = await createProvider("Cloud", ["g", "e"]);
    await storeParameters((parameters) => {
      parameters.generation = { ...parameters.generation, providerId: provider.id, modelName: "g" };
      parameters.embedding = { ...parameters.embedding, providerId: provider.id, modelName: "e" };
    });

    const status = await setup.getSetupStatus();
    assert.deepEqual(status, { providerCount: 1, generation: null, embedding: null });
    assert.equal(setup.isSetupComplete(status), true);
  });

  it("gives the reason of each broken step", async () => {
    await prisma.aIModel.updateMany({ where: { name: "e" }, data: { enabled: false } });
    const status = await setup.getSetupStatus();
    assert.equal(status.generation, null);
    assert.match(status.embedding!, /est désactivé/);
    assert.equal(setup.isSetupComplete(status), false);
  });
});

describe("pipeline save with a provider gone", () => {
  it("a step left on a deleted provider does not block saving the others", async () => {
    const provider = await createProvider("Other", ["g2"]);
    await storeParameters((parameters) => {
      parameters.embedding = { ...parameters.embedding, providerId: "deleted-provider", modelName: "e" };
    });

    const { parameters } = await runtime.getPipelineConfig();
    const saved = await runtime.updatePipelineParameters({
      ...parameters, generation: { ...parameters.generation, providerId: provider.id, modelName: "g2" },
    });
    assert.equal(saved.parameters.generation.providerId, provider.id);
    assert.equal((await runtime.getPipelineConfig()).parameters.generation.modelName, "g2");
  });
});

describe("provider removal", () => {
  it("deletes the provider and its models, unsets the steps on it and keeps the others", async () => {
    await prisma.user.create({ data: { id: "user-frank", name: "frank", email: "frank@example.com" } });
    const gone = await createProvider("Gone", ["m"]);
    const kept = await createProvider("Kept", ["m"]);
    const conversation = await prisma.conversation.create({ data: { userId: "user-frank", title: "t", modelId: gone.models[0].id } });

    await storeParameters((parameters) => {
      parameters.generation = { ...parameters.generation, providerId: gone.id, modelName: "m" };
      parameters.embedding = { ...parameters.embedding, providerId: kept.id, modelName: "m" };
      parameters.retrieval.hybrid.translation = { ...parameters.retrieval.hybrid.translation, providerId: gone.id, modelName: "m" };
      parameters.retrieval.rerank = { ...parameters.retrieval.rerank, providerId: gone.id, modelName: "m" };
    });

    assert.equal(await removal.removeProvider(gone.id), true);

    assert.equal(await prisma.aIProvider.count({ where: { id: gone.id } }), 0);
    assert.equal(await prisma.aIModel.count({ where: { providerId: gone.id } }), 0);
    assert.equal((await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).modelId, null);
    const after = (await runtime.getPipelineConfig()).parameters;
    assert.deepEqual([after.generation.providerId, after.generation.modelName], ["...", "..."]);
    assert.deepEqual([after.embedding.providerId, after.embedding.modelName], [kept.id, "m"]);
    assert.deepEqual(after.retrieval.rerank, { providerId: "", modelName: "", candidates: 20 });
    assert.deepEqual([after.retrieval.hybrid.translation.providerId, after.retrieval.hybrid.translation.modelName], ["", ""]);
  });

  it("returns false for an unknown provider", async () => {
    assert.equal(await removal.removeProvider("unknown"), false);
  });
});
