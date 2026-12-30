import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-chat-models-"));
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

let prisma: typeof import("@/lib/prisma").prisma;
let chatModels: typeof import("./chat-models");
let engine: typeof import("@/lib/ai/chat/engine");
let runtime: typeof import("@/lib/pipeline/runtime");

const capability = (name: "GENERATION" | "EMBEDDING") => ({ connectOrCreate: { where: { name }, create: { name } } });

describe("chat models: what the chat offers every user", () => {
  const ids: Record<string, string> = {};

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    chatModels = await import("./chat-models");
    engine = await import("@/lib/ai/chat/engine");
    runtime = await import("@/lib/pipeline/runtime");

    const model = async (providerId: string, name: string, data: { enabled?: boolean; favorite?: boolean; embedding?: boolean } = {}) =>
      (ids[name] = (await prisma.aIModel.create({
        data: {
          providerId, name, enabled: data.enabled ?? true, favorite: data.favorite ?? false,
          capabilities: capability(data.embedding ? "EMBEDDING" : "GENERATION"),
        },
      })).id);

    const anthropic = await prisma.aIProvider.create({
      data: { type: "ANTHROPIC", source: "REMOTE", name: "Anthropic", configuration: { apiKey: "sk-ant-secret-key-1234" } },
    });
    ids.anthropic = anthropic.id;
    await model(anthropic.id, "zeta", { favorite: true });
    await model(anthropic.id, "alpha");
    await model(anthropic.id, "off", { enabled: false });

    const voyage = await prisma.aIProvider.create({
      data: { type: "VOYAGE", source: "REMOTE", name: "Voyage", configuration: { apiKey: "pa-secret-key-5678" } },
    });
    await model(voyage.id, "voyage-embed", { embedding: true });

    const disabled = await prisma.aIProvider.create({
      data: { type: "OLLAMA_CLOUD", source: "REMOTE", name: "Ollama", enabled: false, configuration: { apiKey: "ollama-secret" } },
    });
    await model(disabled.id, "on-disabled-provider");
  });

  after(async () => {
    await prisma.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  });

  it("offers the enabled generation models of the enabled providers, favorites first, and no configuration", async () => {
    const options = await chatModels.getChatModelOptions();

    assert.deepEqual(options, [{
      id: ids.anthropic, name: "Anthropic", type: "ANTHROPIC",
      models: [
        { id: ids.zeta, name: "zeta", displayName: null, description: null, favorite: true },
        { id: ids.alpha, name: "alpha", displayName: null, description: null, favorite: false },
      ],
    }]);
    const serialized = JSON.stringify(options);
    assert.ok(!serialized.includes("apiKey") && !serialized.includes("configuration") && !serialized.includes("secret"));
  });

  it("isChatModel: true for an offered model only", async () => {
    assert.equal(await chatModels.isChatModel(ids.alpha), true);
    for (const name of ["off", "voyage-embed", "on-disabled-provider"]) assert.equal(await chatModels.isChatModel(ids[name]), false, name);
    assert.equal(await chatModels.isChatModel("unknown"), false);
  });

  it("a conversation whose model was disabled answers with the instance's default model", async () => {
    const user = await prisma.user.create({ data: { id: "user-u", name: "u", email: "u@example.com" } });
    const conversation = await prisma.conversation.create({ data: { userId: user.id, modelId: ids.alpha } });
    const { parameters } = await runtime.getPipelineConfig();
    const defaults = { ...parameters, generation: { ...parameters.generation, providerId: ids.anthropic, modelName: "zeta" } };

    assert.deepEqual((await engine.getConversationModels(conversation.id, defaults)).generationModel, { providerId: ids.anthropic, modelName: "alpha" });

    await prisma.aIModel.update({ where: { id: ids.alpha }, data: { enabled: false } });
    assert.equal(await chatModels.getConversationChatModel(conversation.id), null);
    assert.deepEqual((await engine.getConversationModels(conversation.id, defaults)).generationModel, { providerId: ids.anthropic, modelName: "zeta" });
  });

  it("a disabled default model: a user is told to warn the admin, the admin gets the details", async () => {
    const { getPipelineProvider } = await import("@/lib/pipeline/config");
    const { PipelineSetupError, userErrorMessage } = await import("@/lib/ai/chat/error-message");
    const error = await getPipelineProvider({ providerId: ids.anthropic, modelName: "off" }, "génération").catch((caught: unknown) => caught);

    assert.ok(error instanceof PipelineSetupError);
    assert.equal(userErrorMessage(error, false), "L'assistant n'est pas encore prêt : prévenez votre administrateur.");
    assert.match(userErrorMessage(error, true), /est désactivé/);
  });
});
