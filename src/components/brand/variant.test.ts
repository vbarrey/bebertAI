import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bebertVariant } from "./variant";

describe("bebertVariant", () => {
  it("drops the arms under 48 px and keeps only the eyes and the body under 20 px", () => {
    assert.equal(bebertVariant(16), "tiny");
    assert.equal(bebertVariant(19), "tiny");
    assert.equal(bebertVariant(20), "armless");
    assert.equal(bebertVariant(47), "armless");
    assert.equal(bebertVariant(48), "full");
    assert.equal(bebertVariant(240), "full");
  });
});
