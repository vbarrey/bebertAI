import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bebertVariant, nextBlink } from "./variant";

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

describe("nextBlink", () => {
  it("waits 2.5 to 6 s and blinks twice one time in four", () => {
    assert.deepEqual(nextBlink(() => 0), { delay: 2500, double: true });
    assert.deepEqual(nextBlink(() => 0.999), { delay: 2500 + 0.999 * 3500, double: false });

    const draws = [0.5, 0.25];
    assert.deepEqual(nextBlink(() => draws.shift()!), { delay: 4250, double: false });
  });
});
