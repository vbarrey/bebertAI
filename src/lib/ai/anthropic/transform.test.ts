import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type Anthropic from "@anthropic-ai/sdk";

import { AnthropicProvider } from "./provider";
import { toAnthropicChatRequest, toAnthropicToolRequest, toAppModel } from "./transform";

describe("toAnthropicChatRequest", () => {
    it("moves the system messages to the system prompt and drops the temperature", () => {
        const request = toAnthropicChatRequest({
            modelName: "claude-opus-5-5",
            messages: [
                { role: "system", content: "Réponds en français." },
                { role: "user", content: "Bonjour" },
                { role: "assistant", content: "Bonjour !" },
                { role: "user", content: "Ça va ?" },
            ],
            temperature: 0.7,
            maxTokens: 1000,
        });

        // Cached: the same system prompt comes with every question.
        assert.deepEqual(request.system, [{ type: "text", text: "Réponds en français.", cache_control: { type: "ephemeral" } }]);
        assert.equal("cache_control" in request, false);
        assert.deepEqual(request.messages.map((message) => message.role), ["user", "assistant", "user"]);
        assert.equal(request.max_tokens, 1000);
        assert.equal("temperature" in request, false);
        // Opus 5.5 cannot turn thinking off: low effort instead.
        assert.equal("thinking" in request, false);
        assert.deepEqual(request.output_config, { effort: "low" });
    });

    it("thinks as little as each model allows without think, keeping the JSON format", () => {
        const ask = (modelName: string) => toAnthropicChatRequest({
            modelName,
            messages: [{ role: "user", content: "q" }],
            maxTokens: 64,
            format: { type: "object", properties: {} },
        });

        const haiku = ask("claude-haiku-5-5");
        assert.deepEqual(haiku.thinking, { type: "disabled" });
        assert.equal(haiku.output_config?.effort, "low");
        assert.equal(haiku.output_config?.format?.type, "json_schema");

        const sonnet = ask("claude-sonnet-5-5");
        assert.deepEqual(sonnet.thinking, { type: "between_tools" });
        assert.equal(sonnet.output_config?.effort, undefined);

        const older = ask("claude-haiku-4-5");
        assert.equal("thinking" in older, false);
        assert.deepEqual(Object.keys(older.output_config ?? {}), ["format"]);
    });

    it("closes the JSON schema and asks for thinking only when wanted", () => {
        const request = toAnthropicChatRequest({
            modelName: "m",
            messages: [{ role: "user", content: "q" }],
            think: true,
            format: { type: "object", properties: { fr: { type: "string" } }, required: ["fr"] },
        });

        assert.deepEqual(request.thinking, { type: "adaptive" });
        assert.deepEqual(request.output_config?.format, {
            type: "json_schema",
            schema: { additionalProperties: false, type: "object", properties: { fr: { type: "string" } }, required: ["fr"] },
        });
        assert.equal(request.max_tokens, 16000);
    });
});

describe("Anthropic tool calling", () => {
    const tools = [{ name: "search", description: "Cherche", inputSchema: { type: "object", properties: { requete: { type: "string" } } } }];
    const call = { id: "toolu_1", name: "search", input: { requete: "contrat" } };

    it("sends the calls in the assistant turn and the results in a user message", () => {
        const request = toAnthropicToolRequest({
            modelName: "m",
            tools,
            toolChoice: "none",
            messages: [
                { role: "system", content: "S" },
                { role: "user", content: "Q" },
                { role: "assistant", content: "", toolCalls: [call] },
                { role: "tool", results: [{ callId: "toolu_1", content: "rien", isError: true }] },
            ],
        });

        assert.deepEqual(request.system, [{ type: "text", text: "S", cache_control: { type: "ephemeral" } }]);
        // The conversation cached too: the next round of the agent sends it again.
        assert.deepEqual(request.cache_control, { type: "ephemeral" });
        assert.deepEqual(request.tools, [{ name: "search", description: "Cherche", input_schema: tools[0].inputSchema }]);
        assert.deepEqual(request.tool_choice, { type: "none" });
        assert.deepEqual(request.messages, [
            { role: "user", content: "Q" },
            { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "search", input: { requete: "contrat" } }] },
            { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "rien", is_error: true }] },
        ]);
    });

    it("without think, the same thinking settings as without tools; a previous turn sent back unchanged", () => {
        const written = [
            { type: "thinking", thinking: "…", signature: "sig" },
            { type: "tool_use", id: "toolu_1", name: "search", input: { requete: "contrat" } },
        ];
        const request = (modelName: string, think = false) => toAnthropicToolRequest({
            modelName,
            think,
            tools,
            messages: [
                { role: "user", content: "Q" },
                { role: "assistant", content: "", toolCalls: [call], providerData: written },
                { role: "tool", results: [{ callId: "toolu_1", content: "ok" }] },
            ],
        });

        const haiku = request("claude-haiku-5-5");
        assert.deepEqual([haiku.thinking, haiku.output_config], [{ type: "disabled" }, { effort: "low" }]);
        assert.deepEqual(haiku.messages[1], { role: "assistant", content: written });
        assert.deepEqual(request("claude-sonnet-5-5").thinking, { type: "between_tools" });
        assert.deepEqual([request("claude-opus-5-5").thinking, request("claude-opus-5-5").output_config], [undefined, { effort: "low" }]);
        assert.deepEqual([request("claude-sonnet-4-6").thinking, request("claude-sonnet-4-6").output_config], [undefined, undefined]);
        assert.deepEqual(request("claude-haiku-5-5", true).thinking, { type: "adaptive" });
    });

    it("announces the tools and vision capabilities on every Claude model", () => {
        const model = { id: "claude-opus-5-5", display_name: "Claude Opus 5.5" } as Anthropic.ModelInfo;
        assert.deepEqual(toAppModel(model).capabilities, ["GENERATION", "TOOLS", "VISION", "DOCUMENTS"]);
    });

    // A provider whose Claude streams the given text then ends with the given message.
    function fakeProvider(final: object, text = "") {
        const requests: Anthropic.MessageStreamParams[] = [];
        const provider = new AnthropicProvider("id", "Anthropic", { apiKey: "k" });
        provider.client = {
            messages: {
                stream(request: Anthropic.MessageStreamParams) {
                    requests.push(request);
                    return {
                        async *[Symbol.asyncIterator]() {
                            if (text) yield { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } };
                        },
                        finalMessage: async () => final,
                    };
                },
            },
        } as unknown as Anthropic;
        return { provider, requests };
    }

    async function events(provider: AnthropicProvider) {
        const all = [];
        for await (const event of provider.chatWithTools({ modelName: "m", tools, messages: [{ role: "user", content: "Q" }] })) {
            all.push(event);
        }
        return all;
    }

    it("streams the text, gathers the tool_use blocks in one tool_calls and sends the turn back as written", async () => {
        const content = [
            { type: "thinking", thinking: "", signature: "sig" },
            { type: "text", text: "Je cherche.", citations: null },
            { type: "tool_use", id: "toolu_1", name: "search", input: { requete: "contrat" } },
        ];
        const { provider, requests } = fakeProvider({ stop_reason: "tool_use", content }, "Je cherche.");

        assert.deepEqual(await events(provider), [
            { type: "text", text: "Je cherche." },
            { type: "tool_calls", calls: [call], providerData: content },
            { type: "done", stopReason: "tool_calls" },
        ]);

        // The thinking block goes back unchanged with the next round, through providerData.
        await provider.chatWithTools({
            modelName: "m",
            tools,
            messages: [
                { role: "user", content: "Q" },
                { role: "assistant", content: "Je cherche.", toolCalls: [call], providerData: content },
                { role: "tool", results: [{ callId: "toolu_1", content: "trouvé" }] },
            ],
        }).next();
        assert.deepEqual(requests[1].messages[1], { role: "assistant", content });
    });

    it("ends on max_tokens without the truncated calls", async () => {
        const content = [{ type: "tool_use", id: "toolu_1", name: "search", input: {} }];
        const { provider } = fakeProvider({ stop_reason: "max_tokens", content });

        assert.deepEqual(await events(provider), [{ type: "done", stopReason: "max_tokens" }]);
    });

    it("explains a refusal", async () => {
        const { provider } = fakeProvider({ stop_reason: "refusal", stop_details: { explanation: "cyber" }, content: [] });

        await assert.rejects(events(provider), /Le modèle a refusé de répondre : cyber/);
    });
});

describe("AnthropicProvider describeImage", () => {
    function provider(message: object) {
        const requests: Anthropic.MessageStreamParams[] = [];
        const client = new AnthropicProvider("id", "Anthropic", { apiKey: "k" });
        client.client = {
            messages: {
                stream(request: Anthropic.MessageStreamParams) {
                    requests.push(request);
                    return { finalMessage: async () => message };
                },
            },
        } as unknown as Anthropic;
        return { client, requests };
    }

    const input = { model: "claude-haiku-5-5", image: Buffer.from("jpeg"), mimeType: "image/jpeg" as const, prompt: "Décris", maxTokens: 3000 };

    it("sends the image then the prompt, without thinking, and returns the text", async () => {
        const { client, requests } = provider({ stop_reason: "end_turn", content: [{ type: "text", text: "Description : Page vierge." }] });

        assert.deepEqual(await client.describeImage(input), { text: "Description : Page vierge.", truncated: false });
        assert.deepEqual(requests[0], {
            model: "claude-haiku-5-5",
            max_tokens: 3000,
            messages: [{
                role: "user",
                content: [
                    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from("jpeg").toString("base64") } },
                    { type: "text", text: "Décris" },
                ],
            }],
            thinking: { type: "disabled" },
            output_config: { effort: "low" },
        });
    });

    it("asks for the JSON schema given, with the output settings of the model", async () => {
        const { client, requests } = provider({ stop_reason: "end_turn", content: [{ type: "text", text: "{}" }] });
        const format = { type: "object", properties: { contenu: { type: "string" } }, required: ["contenu"] };

        await client.describeImage({ ...input, format });
        assert.deepEqual(requests[0]!.output_config, { effort: "low", format: { type: "json_schema", schema: { additionalProperties: false, ...format } } });
    });

    it("tells when max_tokens cut the transcription", async () => {
        const { client } = provider({ stop_reason: "max_tokens", content: [{ type: "text", text: "Transcription : Marsch" }] });

        assert.deepEqual(await client.describeImage(input), { text: "Transcription : Marsch", truncated: true });
    });

    it("explains a refusal", async () => {
        const { client } = provider({ stop_reason: "refusal", content: [] });

        await assert.rejects(client.describeImage(input), /refusé de lire l'image/);
    });
});

describe("chat attachments sent to the providers", () => {
    const image = { type: "image" as const, mimeType: "image/png" as const, data: "aW1n" };
    const pdf = { type: "pdf" as const, name: "devis.pdf", data: "cGRm", text: "Devis atelier", pages: 2 };

    it("Anthropic: image and document blocks before the text, files in a tool result", () => {
        const request = toAnthropicChatRequest({ modelName: "claude-opus-5-5", messages: [{ role: "user", content: "Résume", files: [image, pdf] }] });
        assert.deepEqual(request.messages[0]!.content, [
            { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1n" } },
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: "cGRm" }, title: "devis.pdf" },
            { type: "text", text: "Résume" },
        ]);

        const tool = toAnthropicToolRequest({
            modelName: "claude-opus-5-5", tools: [],
            messages: [{ role: "tool", results: [{ callId: "c", content: "[Fichier joint : x]", files: [image] }] }],
        });
        assert.deepEqual((tool.messages[0]!.content as Anthropic.ToolResultBlockParam[])[0]!.content, [
            { type: "text", text: "[Fichier joint : x]" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1n" } },
        ]);
    });

    it("OpenAI-compatible and Ollama: images as their base64 parts, the PDF as framed text", async () => {
        const { toOpenAIMessage } = await import("../openai-compatible/provider");
        const { toOlllamaChatRequest } = await import("../ollama-cloud/transform");

        const openai = toOpenAIMessage({ role: "user", content: "Résume", files: [image, pdf] });
        assert.deepEqual((openai.content as { type: string }[])[0], { type: "image_url", image_url: { url: "data:image/png;base64,aW1n" } });
        assert.match((openai.content as { text?: string }[])[1]!.text!, /^Résume\n\nFichier joint[\s\S]*<document nom="devis.pdf">\nDevis atelier\n<\/document>$/);

        const [ollama] = (await toOlllamaChatRequest({ modelName: "m", messages: [{ role: "user", content: "Résume", files: [image, pdf] }] })).messages;
        assert.deepEqual(ollama!.images, ["aW1n"]);
        assert.match(ollama!.content, /<document nom="devis.pdf">/);
    });
});
