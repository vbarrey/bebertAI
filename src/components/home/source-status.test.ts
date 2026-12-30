import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sourceStatus } from "./source-status";

describe("sourceStatus", () => {
  it("counts the indexed documents ready and the pending or processing ones being read", () => {
    const status = sourceStatus({ PROCESSED: 3, PENDING: 4, PROCESSING: 1, FAILED: 2, UNPLANNED: 5 });

    assert.equal(status.ready, 3);
    assert.equal(status.reading, 5);
    assert.equal(status.progress, 37);
    assert.equal(status.readyLabel, "3 documents prêts");
  });

  it("has no progress when nothing is being read", () => {
    assert.deepEqual(sourceStatus({}), { ready: 0, reading: 0, progress: null, readyLabel: "0 document prêt" });
    assert.equal(sourceStatus({ PROCESSED: 1 }).progress, null);
    assert.equal(sourceStatus({ PROCESSED: 1 }).readyLabel, "1 document prêt");
  });

  it("starts at 0 % while the first documents are read", () => {
    assert.equal(sourceStatus({ PENDING: 2 }).progress, 0);
  });
});
