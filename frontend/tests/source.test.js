import assert from "node:assert/strict";
import test from "node:test";
import { readPanels, readSource, savePanels, sourceForStation } from "../src/dates.js";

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

test("panel choices round-trip through the dashboard cookie", () => {
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  try {
    let cookie = "";
    let written = "";
    globalThis.document = {
      get cookie() { return cookie; },
      set cookie(value) { written = value; cookie = value.split(";")[0]; },
    };
    globalThis.location = { protocol: "https:" };
    assert.deepEqual(readPanels(), {});
    savePanels({ filters: true, chart: false, solar: false });
    assert.deepEqual(readPanels(), { filters: true, chart: false, solar: false });
    assert.match(written, /SameSite=Lax; Secure$/);
    document.cookie = "deye_panels=%7B%22chart%22%3A%22invalid%22%7D";
    assert.deepEqual(readPanels(), {});
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});
