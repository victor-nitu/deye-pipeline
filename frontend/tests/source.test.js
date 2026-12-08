import assert from "node:assert/strict";
import test from "node:test";
import { readSource, sourceForStation } from "../src/dates.js";

test("configured dongle is the default only without a saved choice", () => {
  assert.equal(sourceForStation(null, 7, [7]), "dongle");
  assert.equal(sourceForStation(null, 8, [7]), "cloud");
  assert.equal(sourceForStation("cloud", 7, [7]), "cloud");
  assert.equal(sourceForStation("dongle", 8, [7]), "dongle");
});

test("source cookie distinguishes no preference from an explicit Cloud choice", () => {
  const previous = globalThis.document;
  try {
    globalThis.document = { cookie: "" };
    assert.equal(readSource(), null);
    globalThis.document.cookie = "deye_source=cloud";
    assert.equal(readSource(), "cloud");
    globalThis.document.cookie = "deye_source=dongle";
    assert.equal(readSource(), "dongle");
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
