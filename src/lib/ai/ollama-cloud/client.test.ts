import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { OllamaCloudClient } from "./client";
import { parseOllamaCloudConfig } from "./config";
import { OllamaCloudProvider } from "./provider";
import { toAppCapabilities, toOllamaToolRequest } from "./transform";
import { ToolChatRequest, ToolsUnsupportedError } from "../tools";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Answers with the given body split in the given pieces, recording the request.
function fakeFetch(pieces: string[], status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        const body = new ReadableStream({
            start(controller) {
                pieces.forEach((piece) => controller.enqueue(new TextEncoder().encode(piece)));
                controller.close();
            },
        });
        return new Response(body, { status });
    }) as typeof fetch;
    return calls;
}

const line = (content: string, done = false) =>
    JSON.stringify({ model: "m", created_at: "", message: { role: "assistant", content }, done }) + "\n";

describe("OllamaCloudClient", () => {
    const client = new OllamaCloudClient(parseOllamaCloudConfig({ apiKey: "secret" }));

    it("sends the API key to ollama.com and streams the answer split across reads", async () => {
        const answer = line("Bon") + line("jour") + line("", true);
        const calls = fakeFetch([answer.slice(0, 30), answer.slice(30)]);

        const contents: string[] = [];
        for await (const chunk of client.chat({ model: "m", messages: [] })) contents.push(chunk.message.content);

        assert.deepEqual(contents, ["Bon", "jour"]);
        assert.equal(calls[0].url, "https://ollama.com/api/chat");
        assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer secret");
    });

    it("explains a refused API key", async () => {
        fakeFetch(['{"error":"unauthorized"}'], 401);
        await assert.rejects(client.models(), /Clé API Ollama Cloud refusée/);
    });

    it("checks the API key: refused on 401, accepted when only the missing model is refused", async () => {
        fakeFetch(['{"error":"Unauthorized"}'], 401);
        await assert.rejects(client.checkApiKey(), /Clé API Ollama Cloud refusée/);

        fakeFetch(['{"error":"model is required"}'], 400);
        await client.checkApiKey();
    });

    it("tells whether a model needs usage credits: 402 yes, an answer no, another error unknown", async () => {
        fakeFetch(['{"error":"this model is not included in your free usage"}'], 402);
        assert.equal(await client.requiresCredits("m"), true);

        fakeFetch([line("O", true)]);
        assert.equal(await client.requiresCredits("m"), false);

        fakeFetch(['{"error":"too many requests"}'], 429);
        assert.equal(await client.requiresCredits("m"), undefined);
    });

    it("refuses a configuration without API key", () => {
        assert.throws(() => parseOllamaCloudConfig({ host: "https://ollama.com" }), /Invalid Ollama Cloud configuration/);
    });

    it("calls ollama.com whatever address was stored", () => {
        assert.equal(parseOllamaCloudConfig({ apiKey: "k", host: "http://qdrant:6333" }).host, "https://ollama.com");
    });
});

describe("OllamaCloudProvider tool calling", () => {
    const provider = new OllamaCloudProvider("id", "Ollama", parseOllamaCloudConfig({ apiKey: "secret" }));
    const tools = [{ name: "rechercher", description: "Cherche", inputSchema: { type: "object" } }];

    async function events(input: ToolChatRequest) {
        const all = [];
        for await (const event of provider.chatWithTools(input)) all.push(event);
        return all;
    }

    it("turns the streamed tool_calls into ToolCall, with an id when Ollama gives none", async () => {
        const chunk = (message: object, done = false) =>
            JSON.stringify({ model: "m", created_at: "", message: { role: "assistant", content: "", ...message }, done, done_reason: done ? "stop" : undefined }) + "\n";
        const calls = fakeFetch([
            chunk({ tool_calls: [{ id: "call_1", function: { name: "rechercher", arguments: { requete: "a" } } }] }),
            chunk({ tool_calls: [{ function: { index: 1, name: "rechercher", arguments: { requete: "b" } } }] }),
            chunk({}, true),
        ]);

        const result = await events({ modelName: "m", tools, messages: [{ role: "user", content: "Q" }] });

        const request = JSON.parse(calls[0].init.body as string);
        assert.deepEqual(request.tools, [{ type: "function", function: { name: "rechercher", description: "Cherche", parameters: { type: "object" } } }]);
        assert.equal(result.length, 2);
        assert.equal(result[0].type, "tool_calls");
        const toolCalls = result[0].type === "tool_calls" ? result[0].calls : [];
        assert.deepEqual(toolCalls[0], { id: "call_1", name: "rechercher", input: { requete: "a" } });
        assert.deepEqual({ ...toolCalls[1], id: "" }, { id: "", name: "rechercher", input: { requete: "b" } });
        assert.ok(toolCalls[1].id);
        assert.deepEqual(result[1], { type: "done", stopReason: "tool_calls" });
    });

    it("streams a text answer", async () => {
        fakeFetch([line("Bon") + line("jour") + line("", true)]);
        assert.deepEqual(await events({ modelName: "m", tools, messages: [{ role: "user", content: "Q" }] }), [
            { type: "text", text: "Bon" },
            { type: "text", text: "jour" },
            { type: "done", stopReason: "end" },
        ]);
    });

    it("gives the thinking with the calls and sends it back with the next round", async () => {
        const chunk = (message: object, done = false) =>
            JSON.stringify({ model: "m", created_at: "", message: { role: "assistant", content: "", ...message }, done, done_reason: done ? "stop" : undefined }) + "\n";
        fakeFetch([
            chunk({ thinking: "Il faut " }),
            chunk({ thinking: "chercher.", tool_calls: [{ id: "c1", function: { name: "rechercher", arguments: {} } }] }),
            chunk({}, true),
        ]);

        const result = await events({ modelName: "m", tools, messages: [{ role: "user", content: "Q" }] });
        const toolCalls = result[0]!;
        assert.equal(toolCalls.type === "tool_calls" && toolCalls.providerData, "Il faut chercher.");

        const request = toOllamaToolRequest({
            modelName: "m",
            tools,
            messages: [{ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "rechercher", input: {} }], providerData: "Il faut chercher." }],
        });
        assert.equal(request.messages[0]!.thinking, "Il faut chercher.");
    });

    it("explains an empty answer, without text nor call", async () => {
        fakeFetch([line("", true)]);
        await assert.rejects(events({ modelName: "m", tools, messages: [{ role: "user", content: "Q" }] }), /Réponse vide du modèle/);
    });

    it("throws ToolsUnsupportedError when the model does not support tools", async () => {
        fakeFetch(['{"error":"registry.ollama.ai/library/gemma3:4b does not support tools"}'], 400);
        await assert.rejects(events({ modelName: "gemma3:4b", tools, messages: [{ role: "user", content: "Q" }] }), ToolsUnsupportedError);
    });

    it("sends one tool message per result, named after its call, and no tools when the model must answer", () => {
        const request = toOllamaToolRequest({
            modelName: "m",
            tools,
            toolChoice: "none",
            messages: [
                { role: "user", content: "Q" },
                { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "rechercher", input: { requete: "a" } }, { id: "c2", name: "lire_document", input: { id: "d" } }] },
                { role: "tool", results: [{ callId: "c1", content: "r1" }, { callId: "c2", content: "r2", isError: true }] },
            ],
        });

        assert.equal("tools" in request, false);
        assert.deepEqual(request.messages.slice(1), [
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { function: { name: "rechercher", arguments: { requete: "a" } } },
                    { function: { name: "lire_document", arguments: { id: "d" } } },
                ],
            },
            { role: "tool", content: "r1", tool_name: "rechercher" },
            { role: "tool", content: "r2", tool_name: "lire_document" },
        ]);
    });

    it("maps the tools and vision capabilities", () => {
        assert.deepEqual(toAppCapabilities(["completion", "tools", "thinking", "vision"]), ["GENERATION", "TOOLS", "VISION"]);
    });

    it("sends the image in base64 to /api/chat, without thinking, and returns the whole answer", async () => {
        const calls = fakeFetch([line("Description : ") + line("schéma") + line("", true)]);

        const text = await provider.describeImage({ model: "gemma3", image: Buffer.from("png"), mimeType: "image/jpeg", prompt: "Décris", maxTokens: 3000 });

        assert.deepEqual(text, { text: "Description : schéma", truncated: false });
        const request = JSON.parse(calls[0].init.body as string);
        assert.deepEqual(request.messages, [{ role: "user", content: "Décris", images: [Buffer.from("png").toString("base64")] }]);
        assert.equal(request.think, false);
    });
});
