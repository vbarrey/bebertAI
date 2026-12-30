import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GoogleDriveAuthError } from "@/lib/google-drive/auth";
import { GoogleDriveApiError } from "@/lib/google-drive/client";
import { chunkingSignature } from "@/lib/pipeline/parameters";

import { keepsChunksWithoutFile, reusesChunks } from "./reindex";

const pipeline = {
    extraction: { ocrEnabled: true, ocrMinCharsPerPage: 50, ocrLanguages: ["fra", "eng"], vision: { providerId: "", modelName: "" } },
    chunking: { chunkSize: 2000, chunkOverlap: 200 },
};

describe("chunkingSignature", () => {
    it("is the same for parameters stored before the OCR fields existed, once their defaults are filled", () => {
        assert.equal(chunkingSignature({ ...pipeline, extraction: { ocrEnabled: true } as typeof pipeline.extraction }), chunkingSignature(pipeline));
    });

    it("changes with the extraction or the chunking", () => {
        assert.notEqual(chunkingSignature({ ...pipeline, chunking: { chunkSize: 1000, chunkOverlap: 200 } }), chunkingSignature(pipeline));
        assert.notEqual(chunkingSignature({ ...pipeline, extraction: { ...pipeline.extraction, ocrEnabled: false } }), chunkingSignature(pipeline));
    });

    it("changes with the chunking version: documents chunked by the previous code are chunked again", () => {
        assert.notEqual(chunkingSignature(pipeline, "", undefined, 1), chunkingSignature(pipeline));
    });
});

describe("chunkingSignature with a vision model", () => {
    const haiku = { providerType: "ANTHROPIC", modelName: "claude-haiku-5-5" };

    it("is the same for every format while it is unset", () => {
        assert.equal(chunkingSignature(pipeline, "PDF"), chunkingSignature(pipeline));
        assert.equal(chunkingSignature(pipeline, "JPEG"), chunkingSignature(pipeline));
    });

    it("changes with the vision model for the images only", () => {
        assert.equal(chunkingSignature(pipeline, "PDF", haiku), chunkingSignature(pipeline, "PDF"));
        assert.notEqual(chunkingSignature(pipeline, "JPEG", haiku), chunkingSignature(pipeline, "JPEG"));
        assert.notEqual(chunkingSignature(pipeline, "PNG", haiku), chunkingSignature(pipeline, "PNG", { ...haiku, modelName: "claude-sonnet-5-5" }));
        assert.notEqual(chunkingSignature(pipeline, "PNG", haiku), chunkingSignature(pipeline, "PNG", { ...haiku, providerType: "OLLAMA_CLOUD" }));
    });

    it("keeps the chunking version with the vision model: an image of the old chunking is read again", () => {
        assert.notEqual(chunkingSignature(pipeline, "JPEG", haiku, 1), chunkingSignature(pipeline, "JPEG", haiku));
    });

    it("ignores the provider id of the instance: an image of a bundle read by the same model keeps its chunks", () => {
        const elsewhere = { ...pipeline, extraction: { ...pipeline.extraction, vision: { providerId: "other-instance-id", modelName: "claude-haiku-5-5" } } };

        assert.equal(chunkingSignature(elsewhere, "JPEG", haiku), chunkingSignature(pipeline, "JPEG", haiku));
    });

    it("is the one of the images already read, whatever the vision prompt: they are not read nor paid again", () => {
        const archives = {
            extraction: { ocrEnabled: true, ocrMinCharsPerPage: 50, ocrLanguages: ["fra", "eng", "deu", "rus"], vision: { providerId: "anthropic-id", modelName: "claude-haiku-5-5" } },
            chunking: { chunkSize: 2000, chunkOverlap: 150 },
        };

        // Stored in Document.chunkedWith by the images read before the verdict on empty pages.
        assert.equal(
            chunkingSignature(archives, "JPEG", haiku),
            '{"version":2,"extraction":{"ocrEnabled":true,"ocrMinCharsPerPage":50,"ocrLanguages":["fra","eng","deu","rus"],' +
                '"vision":{"providerType":"ANTHROPIC","modelName":"claude-haiku-5-5"}},"chunking":{"chunkSize":2000,"chunkOverlap":150}}',
        );
    });
});

describe("reindex", () => {
    const signature = chunkingSignature(pipeline);

    it("only embeds again the chunks made with the pipeline's extraction and chunking", () => {
        assert.equal(reusesChunks({ chunkedWith: signature }, 12, signature), true);
        assert.equal(reusesChunks({ chunkedWith: chunkingSignature({ ...pipeline, chunking: { chunkSize: 1000, chunkOverlap: 0 } }) }, 12, signature), false);
        // Indexed before the signature existed, or never chunked.
        assert.equal(reusesChunks({ chunkedWith: null }, 12, signature), false);
        assert.equal(reusesChunks({ chunkedWith: signature }, 0, signature), false);
    });

    it("keeps the chunks when the Drive file is out of reach for good, never for a passing failure", () => {
        assert.equal(keepsChunksWithoutFile(12, new GoogleDriveAuthError()), true);
        assert.equal(keepsChunksWithoutFile(12, new GoogleDriveApiError(404, "File not found")), true);
        assert.equal(keepsChunksWithoutFile(12, new GoogleDriveApiError(503, "Backend Error")), false);
        assert.equal(keepsChunksWithoutFile(0, new GoogleDriveAuthError()), false);
        assert.equal(keepsChunksWithoutFile(12, new Error("OCR crashed")), false);
    });
});
