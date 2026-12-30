/**
 * Compares the classic answer (first pass then one generation) with the agent answer (same first pass, then tools).
 *
 * Usage: npm run eval:agent -- [--limit 20] [--user email] [--top-k n]
 *
 * (a) The precise questions of data/questions.json: source page among the cited sources, median time to the first
 *     token of the answer, tool calls per question. The agent should do no worse than the classic answer.
 * (b) data/multistep.json, written by hand on the local documents (format: multistep.example.json): share of the
 *     expected documents cited.
 * Answers with the pipeline's generation model, which must call tools (paid calls). A temporary conversation of the
 * evaluated user, outside any project, gives the documents searched; it is deleted at the end, on Ctrl+C, or at the
 * next run if the process was killed. Refused with NODE_ENV=production unless --allow-production is given.
 */
import path from "node:path";

import { AGENT_TOOLS, SourceRegistry, type AgentContext } from "@/lib/ai/agent/tools";
import { runAgentLoop } from "@/lib/ai/agent/loop";
import { agentMessages } from "@/lib/ai/agent/prompt";
import { citedSources } from "@/lib/ai/chat/citations";
import { supportsToolCalling } from "@/lib/ai/tools";
import { getPipelineProvider } from "@/lib/pipeline/config";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/pipeline/default";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import { buildRagContext, withRagContext, type Excerpt } from "@/lib/rag/context";
import { getSearchableDocumentIds } from "@/lib/rag/retrieval/document-scope";
import { searchDocuments } from "@/lib/rag/retrieval/search";

import {
    argument,
    DATA_DIR,
    evaluationUserId,
    loadPipelineParameters,
    prisma,
    QUESTIONS_FILE,
    readJson,
    type EvaluationItem,
} from "./common";

const MULTISTEP_FILE = path.join(DATA_DIR, "multistep.json");
const CONVERSATION_TITLE = "Évaluation de l'agent";

/** A question needing several documents, and the ids of the documents a good answer cites. */
type MultistepItem = { question: string; expectedDocumentIds: string[] };

type Mode = "classique" | "agent";
type Answer = { cited: Excerpt[]; firstTokenMs: number | null; toolCalls: number };

async function answer(mode: Mode, question: string, context: AgentContext): Promise<Answer> {
    const { parameters } = context;
    const client = await getPipelineProvider(parameters.generation, "génération");
    const start = performance.now();
    const sources = new SourceRegistry();

    const first = await searchDocuments({
        query: question,
        documentIds: await getSearchableDocumentIds(context.conversationId),
        userId: context.userId,
        parameters,
    });
    const firstPass = sources.add(first);

    const settings = {
        modelName: parameters.generation.modelName,
        temperature: parameters.generation.temperature,
        maxTokens: parameters.generation.maxTokens,
        think: parameters.generation.think,
    };
    const systemPrompt = parameters.generation.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT;
    const ragContext = buildRagContext(firstPass);

    let text = "";
    let firstTokenMs: number | null = null;
    let toolCalls = 0;
    const received = (content: string) => {
        firstTokenMs ??= performance.now() - start;
        text += content;
    };

    if (mode === "classique") {
        // Same messages as the chat's classic answer (engine.ts).
        const messages = [
            { role: "system" as const, content: systemPrompt },
            { role: "user" as const, content: withRagContext(question, ragContext) },
        ];
        for await (const chunk of client.chat({ ...settings, messages })) received(chunk.content);
    } else {
        if (!supportsToolCalling(client)) throw new Error("Le modèle de génération ne sait pas appeler d'outils.");

        const loop = runAgentLoop({
            client,
            request: { ...settings, messages: agentMessages({ systemPrompt, history: [{ role: "user", content: question }], ragContext: buildRagContext(firstPass, { agent: true }) }) },
            context,
            sources,
            maxToolRounds: parameters.agent.maxToolRounds,
        });
        for await (const event of loop) {
            if (event.type === "content") received(event.content);
            if (event.type === "step") toolCalls++;
            if (event.type === "content_reset") {
                text = "";
                firstTokenMs = null;
            }
        }
    }

    return { cited: citedSources(text, sources.excerpts.length).map((n) => sources.get(n)!), firstTokenMs, toolCalls };
}

/** One more try on a failure: a local model may crash once (out of memory) without making the run worthless. */
async function answerWithRetry(mode: Mode, question: string, context: AgentContext): Promise<Answer> {
    try {
        return await answer(mode, question, context);
    } catch (error) {
        console.warn(`\nNouvel essai après une erreur : ${error instanceof Error ? error.message : error}`);
        return answer(mode, question, context);
    }
}

const onPage =(excerpt: Excerpt, page: number | null) =>
    page === null || excerpt.firstPage === null || (excerpt.firstPage <= page && page <= (excerpt.lastPage ?? excerpt.firstPage));

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length === 0 ? NaN : sorted[Math.floor(sorted.length / 2)]!;
};

const percent = (part: number, total: number) => `${Math.round((part / Math.max(total, 1)) * 100)} %`.padStart(6);

async function main() {
    if (process.env.NODE_ENV === "production" && !process.argv.includes("--allow-production")) {
        throw new Error("NODE_ENV=production : ajoutez --allow-production pour évaluer sur ces données (appels payants).");
    }

    const parameters: PipelineParameters = await loadPipelineParameters();
    // --top-k n: a first pass finding less, to see what the tools add on a small set of documents.
    const topK = Number(argument("top-k", "0"));
    if (topK > 0) parameters.retrieval.topK = topK;
    // --user <email>: another user's documents than the first admin's.
    const email = argument("user", "");
    const userId = email ? (await prisma.user.findUniqueOrThrow({ where: { email } })).id : await evaluationUserId();
    const limit = Number(argument("limit", "20"));
    const items = (await readJson<EvaluationItem[]>(QUESTIONS_FILE))?.slice(0, limit) ?? [];
    const multistep = await readJson<MultistepItem[]>(MULTISTEP_FILE) ?? [];

    if (items.length === 0 && multistep.length === 0) {
        throw new Error(`Ni ${QUESTIONS_FILE} (npm run eval:questions) ni ${MULTISTEP_FILE} (voir multistep.example.json).`);
    }

    // Before any paid call.
    if (!supportsToolCalling(await getPipelineProvider(parameters.generation, "génération"))) {
        throw new Error(`Le modèle ${parameters.generation.modelName} ne sait pas appeler d'outils : rien à comparer.`);
    }

    // Left by a run killed before its cleanup.
    await prisma.conversation.deleteMany({ where: { userId, title: CONVERSATION_TITLE, messages: { none: {} } } });
    const conversation = await prisma.conversation.create({ data: { userId, title: CONVERSATION_TITLE } });
    process.once("SIGINT", () => {
        prisma.conversation.deleteMany({ where: { id: conversation.id } }).finally(() => process.exit(130));
    });
    const context: AgentContext = { conversationId: conversation.id, userId, parameters };

    try {
        console.log(`Modèle ${parameters.generation.modelName}, ${AGENT_TOOLS.length} outils, ${parameters.agent.maxToolRounds} tours au plus`);

        if (items.length > 0) {
            console.log(`\n(a) ${items.length} questions simples`);
            console.log(`${"mode".padEnd(10)}  page citée  1er token médian  appels d'outils`);

            for (const mode of ["classique", "agent"] as const) {
                let found = 0;
                let toolCalls = 0;
                const firstTokens: number[] = [];

                for (const [index, item] of items.entries()) {
                    process.stdout.write(`\r${mode} ${index + 1}/${items.length}…`);
                    const result = await answerWithRetry(mode, item.questions.precise, context);

                    found += result.cited.some((excerpt) => excerpt.documentId === item.documentId && onPage(excerpt, item.pageNumber)) ? 1 : 0;
                    toolCalls += result.toolCalls;
                    if (result.firstTokenMs !== null) firstTokens.push(result.firstTokenMs);
                }

                process.stdout.write("\r");
                console.log([
                    mode.padEnd(10),
                    percent(found, items.length).padStart(11),
                    `${(median(firstTokens) / 1000).toFixed(1)} s`.padStart(17),
                    (toolCalls / items.length).toFixed(2).padStart(16),
                ].join(" "));
            }
        }

        if (multistep.length > 0) {
            console.log(`\n(b) ${multistep.length} questions multi-étapes`);
            console.log(`${"mode".padEnd(10)}  documents attendus cités  appels d'outils`);

            for (const mode of ["classique", "agent"] as const) {
                let share = 0;
                let toolCalls = 0;

                for (const [index, item] of multistep.entries()) {
                    process.stdout.write(`\r${mode} ${index + 1}/${multistep.length}…`);
                    const result = await answerWithRetry(mode, item.question, context);
                    const cited = new Set(result.cited.map((excerpt) => excerpt.documentId));

                    share += item.expectedDocumentIds.filter((id) => cited.has(id)).length / Math.max(item.expectedDocumentIds.length, 1);
                    toolCalls += result.toolCalls;
                }

                process.stdout.write("\r");
                console.log([
                    mode.padEnd(10),
                    `${Math.round((share / multistep.length) * 100)} %`.padStart(25),
                    (toolCalls / multistep.length).toFixed(2).padStart(16),
                ].join(" "));
            }
        }
    } finally {
        await prisma.conversation.delete({ where: { id: conversation.id } });
    }
}

main()
    .catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
