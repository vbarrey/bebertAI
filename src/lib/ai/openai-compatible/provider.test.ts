import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import { isLocalUrl, OpenAICompatibleProvider, parseOpenAICompatibleConfig } from "./provider";

type Request = { method: string; url: string; authorization?: string; body: Record<string, unknown> | null };
let requests: Request[] = [];
let respond: (req: Request, res: ServerResponse) => void = () => {};

const server = createServer(async (req: IncomingMessage, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const request = { method: req.method!, url: req.url!, authorization: req.headers.authorization, body: text ? JSON.parse(text) : null };
  requests.push(request);
  respond(request, res);
});

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

let baseUrl = "";
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
after(() => server.close());

function provider(apiKey?: string) {
  requests = [];
  return new OpenAICompatibleProvider("id", "vLLM", parseOpenAICompatibleConfig({ baseUrl: `${baseUrl}/`, apiKey }));
}

describe("OpenAICompatibleProvider", () => {
  it("lists the served models, without key when none is set", async () => {
    respond = (_, res) => json(res, 200, { data: [{ id: "zai-org/GLM-OCR" }] });

    assert.deepEqual(await provider().models(), [{ name: "zai-org/GLM-OCR" }]);
    assert.equal(requests[0]!.url, "/v1/models");
    assert.equal(requests[0]!.authorization, undefined);
  });

  it("streams the chat answer, with the key and the JSON schema", async () => {
    respond = (_, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"choices":[{"delta":{"content":"{\\"contenu\\""}}]}\n\n');
      res.end('data: {"choices":[{"delta":{"content":":\\"vide\\"}"}}]}\n\ndata: [DONE]\n\n');
    };
    const format = { type: "object", properties: { contenu: { type: "string" } } };

    let answer = "";
    for await (const chunk of provider("secret").chat({ modelName: "Qwen/Qwen3-4B", messages: [{ role: "user", content: "?" }], format, think: false, repeatPenalty: 1.2 })) {
      answer += chunk.content;
    }

    assert.equal(answer, '{"contenu":"vide"}');
    assert.equal(requests[0]!.authorization, "Bearer secret");
    assert.deepEqual(requests[0]!.body!.response_format, { type: "json_schema", json_schema: { name: "answer", schema: format } });
    assert.deepEqual(requests[0]!.body!.chat_template_kwargs, { enable_thinking: false });
    assert.equal(requests[0]!.body!.stream, true);
    assert.equal(requests[0]!.body!.repetition_penalty, 1.2);
  });

  it("sends the image in base64 and tells a cut answer", async () => {
    respond = (_, res) => json(res, 200, { choices: [{ message: { content: "Texte" }, finish_reason: "length" }] });

    const reading = await provider().describeImage({ model: "zai-org/GLM-OCR", image: Buffer.from("jpeg"), mimeType: "image/jpeg", prompt: "Text Recognition:", maxTokens: 10, temperature: 0 });

    assert.deepEqual(reading, { text: "Texte", truncated: true });
    const [message] = requests[0]!.body!.messages as { content: unknown[] }[];
    assert.deepEqual(message!.content, [
      { type: "image_url", image_url: { url: `data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}` } },
      { type: "text", text: "Text Recognition:" },
    ]);
    assert.equal(requests[0]!.body!.max_tokens, 10);
    assert.equal(requests[0]!.body!.temperature, 0);
  });

  it("gives up a request when its signal aborts", async () => {
    respond = () => {};
    const controller = new AbortController();
    const reading = provider().describeImage({ model: "m", image: Buffer.from("jpeg"), mimeType: "image/jpeg", prompt: "p", maxTokens: 1, temperature: 0, signal: controller.signal });
    controller.abort();
    await assert.rejects(reading, /Impossible de joindre/);
  });

  it("embeds in the input order", async () => {
    respond = (_, res) => json(res, 200, { data: [{ embedding: [2], index: 1 }, { embedding: [1], index: 0 }] });

    assert.deepEqual(await provider().embed({ model: "Qwen/Qwen3-Embedding-4B", input: ["a", "b"] }), [[1], [2]]);
    assert.equal(requests[0]!.url, "/v1/embeddings");
  });

  it("refuses every call but the listing while the full pause has put the local models to sleep", async () => {
    respond = (_, res) => json(res, 200, { data: [{ id: "m" }] });
    requests = [];
    const asleep = new OpenAICompatibleProvider("id", "vLLM", parseOpenAICompatibleConfig({ baseUrl }), async () => true);
    const refused = (error: Error & { status?: number }) => error.status === 423 && /GPU libéré : ce modèle local est endormi/.test(error.message);

    await assert.rejects(asleep.embed({ model: "m", input: ["a"] }), refused);
    await assert.rejects(asleep.describeImage({ model: "m", image: Buffer.from("jpeg"), mimeType: "image/jpeg", prompt: "p", maxTokens: 1, temperature: 0 }), refused);
    await assert.rejects(asleep.chat({ modelName: "m", messages: [{ role: "user", content: "q" }] }).next(), refused);
    assert.equal(requests.length, 0);

    assert.deepEqual(await asleep.models(), [{ name: "m" }]);
  });

  it("explains a refused key and a refused request, with its status", async () => {
    respond = (_, res) => json(res, 401, { error: { message: "Unauthorized" } });
    await assert.rejects(provider("bad").checkApiKey(), /refuse la clé API/);

    respond = (_, res) => json(res, 400, { error: { message: "max_tokens is too large" } });
    await assert.rejects(provider().embed({ model: "m", input: ["a"] }), (error: Error & { status?: number }) =>
      error.status === 400 && /STATUS 400\) : max_tokens is too large/.test(error.message));
  });

  it("names the address it cannot reach, and refuses a base URL that is not http(s)", async () => {
    const closed = new OpenAICompatibleProvider("id", "vLLM", parseOpenAICompatibleConfig({ baseUrl: "http://127.0.0.1:1/v1" }));
    await assert.rejects(closed.models(), /Impossible de joindre .*127\.0\.0\.1:1\/v1/);

    assert.throws(() => parseOpenAICompatibleConfig({ baseUrl: "file:///etc/passwd" }));
    assert.throws(() => parseOpenAICompatibleConfig({ baseUrl: "localhost:8001" }));
    assert.throws(() => parseOpenAICompatibleConfig({ baseUrl: "http://user:secret@127.0.0.1:8001/v1" }), /ni de mot de passe/);
  });

  it("follows no redirect", async () => {
    respond = (_, res) => res.writeHead(302, { Location: "http://169.254.169.254/" }).end();
    await assert.rejects(provider().models(), /Impossible de joindre/);
  });

  it("tells the servers of this machine or its network", () => {
    for (const url of ["http://127.0.0.1:8001/v1", "http://localhost:8001/v1", "http://vllm-ocr:8000/v1", "http://[::1]:8001/v1",
      "http://host.docker.internal:8001/v1", "http://192.168.1.20:8001/v1", "http://10.0.0.5/v1", "http://172.20.0.3/v1"]) {
      assert.equal(isLocalUrl(url), true, url);
    }
    for (const url of ["https://api.example.com/v1", "http://172.32.0.1/v1", "http://8.8.8.8/v1"]) assert.equal(isLocalUrl(url), false, url);
  });
});
