import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sourceFolder } from "./import";

describe("sourceFolder", () => {
    it("keeps the folder of a file imported with its folder", () => {
        assert.equal(sourceFolder("Documents WW2/RH 8/2622 Essais « Panther »/scan_0001.txt"), "Documents WW2/RH 8/2622 Essais « Panther »");
        assert.equal(sourceFolder(" Archives / RH 8 /scan.pdf"), "Archives/RH 8");
    });

    it("is null for a file imported on its own", () => {
        assert.equal(sourceFolder("scan.pdf"), null);
        assert.equal(sourceFolder(""), null);
        assert.equal(sourceFolder(undefined), null);
    });

    it("is bounded in length", () => {
        assert.equal(sourceFolder(`${"a".repeat(800)}/scan.pdf`)!.length, 500);
    });
});
