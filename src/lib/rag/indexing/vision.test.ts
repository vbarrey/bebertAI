import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import sharp from "sharp";

import type { AIProviderClient } from "@/lib/ai/provider";
import type { DescribeImageRequest, VisionClient } from "@/lib/ai/tools";
import type { ChatRequestInput } from "@/lib/ai/types";

import { cleanFolder, OCR_PROMPT, readByOcr, VISION_PROMPT, visionPrompt } from "./vision";

const VISION = {
    mode: "ocr" as const,
    providerId: "ollama-id",
    modelName: "glm-ocr",
    description: { providerId: "ollama-id", modelName: "gemma3:4b" },
};

const CONTEXT = { name: "RH_8_2622_0145.jpg", folder: "2622 Tiger - Erprobung", metadata: [["Titre", "Bericht"]] as [string, string][] };

let image: Buffer;
before(async () => {
    image = await sharp({ create: { width: 40, height: 60, channels: 3, background: "#ffffff" } }).png().toBuffer();
});

function ocrClient(text: string | Error, requests: DescribeImageRequest[] = []): VisionClient {
    return {
        async describeImage(input) {
            requests.push(input);
            if (text instanceof Error) throw text;
            return { text, truncated: false };
        },
    };
}

// Answers each chat with the next answer of the list.
function describer(answers: string[], requests: ChatRequestInput[] = []): AIProviderClient {
    return {
        async *chat(input: ChatRequestInput) {
            requests.push(input);
            yield { role: "assistant" as const, content: answers.shift() ?? "" };
        },
    } as unknown as AIProviderClient;
}

describe("readByOcr", () => {
    it("indexes the OCR's transcription with the description the text model made of it", async () => {
        const ocrRequests: DescribeImageRequest[] = [];
        const chats: ChatRequestInput[] = [];
        const answer = JSON.stringify({ description: "Rapport d'essai du char Tiger, 17 juin 1943.", contenu: "informatif" });

        const reading = await readByOcr(ocrClient(" Versuchsbericht Tiger \n", ocrRequests), describer([answer], chats), VISION, image, CONTEXT);

        assert.deepEqual(reading, {
            text: "Description : Rapport d'essai du char Tiger, 17 juin 1943.\n\nTranscription : Versuchsbericht Tiger",
            empty: false,
            truncated: false,
        });
        assert.equal(ocrRequests[0]!.prompt, OCR_PROMPT);
        assert.equal(ocrRequests[0]!.model, "glm-ocr");
        assert.equal(ocrRequests[0]!.temperature, 0);
        assert.equal(chats[0]!.modelName, "gemma3:4b");
        const prompt = chats[0]!.messages[0]!.content;
        for (const part of ["Fichier : RH_8_2622_0145.jpg", "Dossier : 2622 Tiger - Erprobung", "Titre : Bericht", "Versuchsbericht Tiger"]) {
            assert.ok(prompt.includes(part), part);
        }
    });

    it("tells an empty page from the description model's verdict", async () => {
        const answer = JSON.stringify({ description: "Page vierge perforée.", contenu: "vide" });
        const reading = await readByOcr(ocrClient("[Blank page with three holes]"), describer([answer]), VISION, image, CONTEXT);

        assert.equal(reading.empty, true);
    });

    it("asks an invalid description once more, then fails with a clear message", async () => {
        const valid = JSON.stringify({ description: "Lettre.", contenu: "informatif" });
        assert.equal((await readByOcr(ocrClient("Brief"), describer(["pas du JSON", valid]), VISION, image, CONTEXT)).empty, false);

        await assert.rejects(
            readByOcr(ocrClient("Brief"), describer(["pas du JSON", JSON.stringify({ description: "", contenu: "peut-être" })]), VISION, image, CONTEXT),
            /Description de l'image par gemma3:4b : réponse invalide/,
        );
    });

    it("lets the description model judge a page the OCR found no text on (blank pages), fails when the OCR fails", async () => {
        const chats: ChatRequestInput[] = [];
        const blank = JSON.stringify({ description: "Page vierge.", contenu: "vide" });
        assert.deepEqual(
            await readByOcr(ocrClient("  "), describer([blank], chats), VISION, image, CONTEXT),
            { text: "Description : Page vierge.", empty: true, truncated: false },
        );
        assert.ok(chats[0]!.messages[0]!.content.includes("(aucun texte reconnu)"));

        await assert.rejects(
            readByOcr(ocrClient(new Error("model 'glm-ocr' not found")), describer([]), VISION, image, CONTEXT),
            /OCR de l'image par glm-ocr : .*not found/,
        );
    });
});

describe("image context", () => {
    it("drops the archive and download suffixes of the folder's parts", () => {
        assert.equal(
            cleanFolder("Archives/RH 8-1588 Panzerkampfwagen IV (Pzkpfw IV).zip.crdownload/scans.rar"),
            "Archives/RH 8-1588 Panzerkampfwagen IV (Pzkpfw IV)/scans",
        );
        assert.equal(cleanFolder("Rapport v1.2/Tiger II"), "Rapport v1.2/Tiger II");
    });

    it("gives the vision model the name, the cleaned folder and the metadata", () => {
        const prompt = visionPrompt({ name: "RH_8_1588_0002.jpg", folder: "Archives/RH 8-1588.zip", metadata: [["Titre", "Tiger"]] });
        assert.ok(prompt.startsWith(VISION_PROMPT));
        assert.match(prompt, /Fichier : RH_8_1588_0002\.jpg\nDossier : Archives\/RH 8-1588\nTitre : Tiger$/);
    });
});
