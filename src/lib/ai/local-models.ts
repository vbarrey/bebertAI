// Frees the GPU of the local model servers while the indexing is paused, and wakes them up before it resumes.
// Ollama unloads its models (keep_alive 0) and reloads them by itself at the next call. vLLM sleeps: its sleep mode
// (--enable-sleep-mode, VLLM_SERVER_DEV_MODE=1 for the endpoints, docker-compose.vllm.yml) must be woken up.

// Level 1: the weights go to the RAM and the KV cache is dropped, the GPU keeps only the CUDA context; /wake_up brings
// them back in seconds. Level 2 drops the weights too, which a /wake_up does not reload.
const VLLM_SLEEP_LEVEL = 1;
const WAKE_UP_TIMEOUT_MS = 120_000;
const WAKE_UP_POLL_MS = 1000;
const CALL_TIMEOUT_MS = 30_000;

// The server answered, with an error status: it is up.
class RefusedError extends Error {}

export type LocalModelServer = { name: string; kind: "ollama" | "vllm"; url: string; apiKey?: string };

async function call(server: LocalModelServer, path: string, init?: { method?: string; body?: unknown }) {
  const res = await fetch(`${server.url}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  if (!res.ok) throw new RefusedError(`${path} : HTTP ${res.status}`);
  return res;
}

async function unloadOllama(server: LocalModelServer) {
  const { models } = await (await call(server, "/api/ps")).json() as { models: { name: string }[] };
  for (const { name } of models) {
    // An embedding model does not generate: it is unloaded by an embedding.
    await call(server, "/api/generate", { method: "POST", body: { model: name, keep_alive: 0 } })
      .catch(() => call(server, "/api/embed", { method: "POST", body: { model: name, input: "", keep_alive: 0 } }));
  }
}

export async function isSleeping(server: LocalModelServer): Promise<boolean> {
  const { is_sleeping } = await (await call(server, "/is_sleeping")).json() as { is_sleeping: boolean };
  return is_sleeping;
}

async function sleepVllm(server: LocalModelServer) {
  await call(server, `/sleep?level=${VLLM_SLEEP_LEVEL}`, { method: "POST" });
  if (!await isSleeping(server)) throw new Error("toujours éveillé");
}

/** Frees the GPU of every server; the messages of those that could not, for the admin. */
export async function releaseLocalModels(servers: LocalModelServer[]): Promise<string[]> {
  const failures = await Promise.all(servers.map(async (server) => {
    try {
      await (server.kind === "ollama" ? unloadOllama(server) : sleepVllm(server));
      return null;
    } catch (error) {
      console.error(`GPU release failed (${server.name}):`, error);
      return `${server.name} n'a pas pu libérer le GPU.`;
    }
  }));
  return failures.filter((failure) => failure !== null);
}

/**
 * Wakes up the sleeping vLLM servers and waits for them to answer; the messages of those still asleep. A server that
 * does not sleep is not asleep, nor one out of reach unless `mustAnswer`: after a full pause, it is one that crashed
 * or still reloads its model.
 */
export async function wakeLocalModels(servers: LocalModelServer[], mustAnswer = false, timeoutMs = WAKE_UP_TIMEOUT_MS): Promise<string[]> {
  const failures = await Promise.all(servers.filter((server) => server.kind === "vllm").map(async (server) => {
    let asleep: boolean;
    try {
      asleep = await isSleeping(server);
    } catch (error) {
      if (!mustAnswer || error instanceof RefusedError) return null;
      console.error(`Wake up check failed (${server.name}):`, error);
      return `${server.name} ne répond pas.`;
    }
    if (!asleep) return null;
    try {
      await call(server, "/wake_up", { method: "POST" });
      for (const deadline = Date.now() + timeoutMs; await isSleeping(server);) {
        if (Date.now() > deadline) throw new Error("toujours endormi");
        await new Promise((resolve) => setTimeout(resolve, WAKE_UP_POLL_MS));
      }
      return null;
    } catch (error) {
      console.error(`Wake up failed (${server.name}):`, error);
      return `${server.name} ne s'est pas réveillé.`;
    }
  }));
  return failures.filter((failure) => failure !== null);
}
