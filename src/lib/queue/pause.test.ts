import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";

import type { LocalModelServer } from "@/lib/ai/local-models";
import { getIndexingPause, pauseIndexing, pauseLabel, releaseGpu, resumeIndexing, type PauseQueue } from "./pause";

// The simulated servers: Ollama with a generation and an embedding model, a vLLM with sleep mode, one without.
let log: string[] = [];
let loaded: string[] = [];
let sleeping = false;
let wakeFails = false;

const server = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const body = text ? JSON.parse(text) : null;
  const json = (status: number, value: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  log.push(`${req.method} ${req.url}${body?.model ? ` ${body.model}` : ""}`);

  switch (`${req.method} ${req.url}`) {
    case "GET /ollama/api/ps":
      return json(200, { models: loaded.map((name) => ({ name })) });
    case "POST /ollama/api/generate":
      if (body.model.includes("embedding")) return json(400, { error: `"${body.model}" does not support generate` });
      loaded = loaded.filter((name) => name !== body.model);
      return json(200, { done: true });
    case "POST /ollama/api/embed":
      loaded = loaded.filter((name) => name !== body.model);
      return json(200, { embeddings: [] });
    case "POST /vllm/sleep?level=1":
      sleeping = true;
      return json(200, {});
    case "GET /vllm/is_sleeping":
      return json(200, { is_sleeping: sleeping });
    case "POST /vllm/wake_up":
      if (wakeFails) return json(500, {});
      sleeping = false;
      return json(200, {});
    default:
      return json(404, { detail: "Not Found" });
  }
});

let servers: LocalModelServer[] = [];
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  servers = [
    { name: "Ollama local", kind: "ollama", url: `${url}/ollama` },
    { name: "vLLM OCR", kind: "vllm", url: `${url}/vllm` },
  ];
});
after(() => server.close());

function fakeQueue() {
  const keys = new Map<string, string>();
  const queue = {
    paused: false,
    active: 0,
    resumedAfter: [] as string[],
    async pause() { queue.paused = true; },
    async resume() { queue.resumedAfter = [...log]; queue.paused = false; },
    async isPaused() { return queue.paused; },
    async getJobCounts() { return { wait: 2, prioritized: 3, delayed: 1, active: queue.active }; },
    toKey: (type: string) => `bull:document-indexing:${type}`,
    getBackend: () => ({
      client: Promise.resolve({
        get: async (key: string) => keys.get(key) ?? null,
        set: async (key: string, value: string) => keys.set(key, value),
        del: async (key: string) => keys.delete(key),
      }),
    }),
  };
  return queue satisfies PauseQueue;
}

beforeEach(() => {
  log = [];
  loaded = ["glm-ocr", "qwen3-embedding:4b-q8_0"];
  sleeping = false;
  wakeFails = false;
});

describe("indexing pause", () => {
  it("shows the queue running, then paused without touching the models", async () => {
    const queue = fakeQueue();
    queue.active = 1;
    const running = await getIndexingPause(queue);
    assert.deepEqual(running, { paused: false, gpuReleased: null, pending: 6, active: 1 });
    assert.equal(pauseLabel(running), "En cours");

    await pauseIndexing(queue);

    assert.equal(pauseLabel(await getIndexingPause(queue)), "En pause");
    assert.equal(log.length, 0);
    assert.deepEqual(loaded, ["glm-ocr", "qwen3-embedding:4b-q8_0"]);
  });

  it("waits for the active jobs, then unloads Ollama's models and puts vLLM to sleep", async () => {
    const queue = fakeQueue();
    queue.active = 2;

    assert.deepEqual(await releaseGpu(queue, servers), { active: 2 });
    assert.equal(queue.paused, true);
    assert.equal(log.length, 0, "no model released while jobs are active");

    queue.active = 0;
    assert.deepEqual(await releaseGpu(queue, servers), { failures: [] });

    assert.deepEqual(loaded, []);
    assert.ok(log.includes("POST /ollama/api/embed qwen3-embedding:4b-q8_0"), "the embedding model is unloaded by an embedding");
    assert.equal(sleeping, true);
    const state = await getIndexingPause(queue);
    assert.deepEqual(state.gpuReleased, { failures: [] });
    assert.equal(pauseLabel(state), "En pause, GPU libéré");
  });

  it("tells which server could not free the GPU, without failing", async () => {
    const queue = fakeQueue();
    const withoutSleep = [...servers, { name: "LM Studio", kind: "vllm" as const, url: `${servers[1].url}-none` }];

    assert.deepEqual(await releaseGpu(queue, withoutSleep), { failures: ["LM Studio n'a pas pu libérer le GPU."] });

    assert.equal(sleeping, true);
    assert.deepEqual((await getIndexingPause(queue)).gpuReleased, { failures: ["LM Studio n'a pas pu libérer le GPU."] });
  });

  it("wakes vLLM up before resuming the queue", async () => {
    const queue = fakeQueue();
    await releaseGpu(queue, servers);
    log = [];

    assert.deepEqual(await resumeIndexing(queue, servers), []);

    assert.deepEqual(queue.resumedAfter, ["GET /vllm/is_sleeping", "POST /vllm/wake_up", "GET /vllm/is_sleeping"]);
    assert.equal(sleeping, false);
    assert.deepEqual(await getIndexingPause(queue), { paused: false, gpuReleased: null, pending: 6, active: 0 });
  });

  it("stays paused while a vLLM does not wake up", async () => {
    const queue = fakeQueue();
    await releaseGpu(queue, servers);
    wakeFails = true;

    assert.deepEqual(await resumeIndexing(queue, servers), ["vLLM OCR ne s'est pas réveillé."]);

    assert.equal(pauseLabel(await getIndexingPause(queue)), "En pause, GPU libéré");
  });

  it("stays paused after a full pause while a vLLM does not answer, not for a server without sleep mode", async () => {
    const queue = fakeQueue();
    await releaseGpu(queue, servers);
    const stopped = { name: "vLLM arrêté", kind: "vllm" as const, url: "http://127.0.0.1:9" };
    const withoutSleep = { name: "LM Studio", kind: "vllm" as const, url: `${servers[1].url}-none` };

    assert.deepEqual(await resumeIndexing(queue, [...servers, stopped, withoutSleep]), ["vLLM arrêté ne répond pas."]);
    assert.equal(queue.paused, true);

    assert.deepEqual(await resumeIndexing(queue, [...servers, withoutSleep]), []);
    assert.equal(queue.paused, false);
  });

  it("fails instead of waiting while Redis is out of reach", async () => {
    const queue = { ...fakeQueue(), pause: () => new Promise<void>(() => {}) };
    await assert.rejects(pauseIndexing(queue), /Redis injoignable/);
  });

  it("resumes after a soft pause, an unreachable vLLM being awake", async () => {
    const queue = fakeQueue();
    await pauseIndexing(queue);

    assert.deepEqual(await resumeIndexing(queue, [{ name: "vLLM arrêté", kind: "vllm", url: "http://127.0.0.1:9" }]), []);
    assert.equal(queue.paused, false);
  });
});
