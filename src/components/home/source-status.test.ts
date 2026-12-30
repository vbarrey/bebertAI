import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sourceStatus } from "./source-status";

describe("sourceStatus", () => {
  it("counts every document, the indexed ones ready and the pending or processing ones being read", () => {
    const status = sourceStatus({ PROCESSED: 3, PENDING: 4, PROCESSING: 1, FAILED: 2, UNPLANNED: 5 });

    assert.equal(status.total, 15);
    assert.equal(status.ready, 3);
    assert.equal(status.reading, 5);
    assert.equal(status.progress, 37);
    assert.equal(status.headline, "3 documents prêts");
    assert.equal(status.progressLabel, "3 sur 8 documents prêts");
  });

  it("has no document at all on the first run", () => {
    const status = sourceStatus({});
    assert.equal(status.total, 0);
    assert.equal(status.progress, null);
  });

  it("agrees with one document", () => {
    assert.equal(sourceStatus({ PROCESSED: 1 }).headline, "1 document prêt");
    assert.equal(sourceStatus({ PROCESSED: 1 }).progress, null);
    assert.equal(sourceStatus({ PENDING: 1 }).progressLabel, "0 sur 1 document prêt");
  });

  it("tells documents being prepared from documents none of which is ready nor being read", () => {
    const preparing = sourceStatus({ PENDING: 2, NEEDREINDEX: 3 });
    assert.equal(preparing.headline, "Vos documents sont en cours de préparation");
    assert.equal(preparing.progress, 0);

    for (const counts of [{ NEEDREINDEX: 3 }, { UNPLANNED: 1 }, { FAILED: 2 }]) {
      const status = sourceStatus(counts);
      assert.ok(status.total > 0);
      assert.equal(status.ready, 0);
      assert.equal(status.headline, "Aucun document prêt pour l'instant");
    }
  });
});
