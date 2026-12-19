import test from "node:test";
import assert from "node:assert/strict";
import { migratePreferences, preference, readPanels, readRange, readSource,
  savePanels, savePreference, saveRange, saveSource } from "../src/dates.js";
import { readings } from "../src/flow-templates/readings.js";

test("preferences migrate once and changes preserve unrelated settings", t => {
  const cookies = new Map([
    ["deye_panels", encodeURIComponent('{"flow":false}')],
    ["deye_source", "cloud"],
    ["deye_range", encodeURIComponent('{"day":"2026-12-19"}')],
    ["session", "untouched"],
  ]);
  const legacy = new Map([["deye-theme", "dark"], ["deye-locale", "ro-RO"], ["deye_ron_kwh", "1,25"]]);
  globalThis.document = {
    get cookie() { return [...cookies].map(([key,value]) => key + "=" + value).join("; "); },
    set cookie(v) {
      const [key,value] = v.split(";")[0].split("=");
      if (v.includes("Max-Age=0")) cookies.delete(key);
      else cookies.set(key,value);
    },
  };
  globalThis.location = { protocol: "https:" };
  globalThis.localStorage = { getItem: key => legacy.get(key), removeItem: key => legacy.delete(key) };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
    delete globalThis.localStorage;
  });
  migratePreferences();
  assert.equal(legacy.size, 0);
  assert.equal(readSource(), "cloud");
  assert.deepEqual(readRange(), { day: "2026-12-19" });
  assert.deepEqual(readPanels(), { flow: false });
  savePreference("template", "homestead");
  savePanels({ chart: false });
  saveSource("dongle");
  saveRange({ monthToDate: true });
  migratePreferences();
  assert.equal(preference("template"), "homestead");
  assert.equal(preference("rate"), "1,25");
  assert.equal(preference("locale"), "ro-RO");
  assert.equal(preference("theme"), "dark");
  assert.deepEqual(readPanels(), { chart: false });
  assert.deepEqual(readRange(), { monthToDate: true });
  assert.equal(readSource(), "dongle");
  assert.equal(cookies.get("session"), "untouched");
  assert.equal(cookies.size, 2);
});

test("Flow distinguishes charging and import from discharge, export and missing data", () => {
  const values = flow => readings(flow, 10, "en-US", label => label).items;
  const items = values({ solar: 4820, grid: 40, battery: -2800, battery_soc: 68, ups: 1780, home: 160 });
  assert.equal(items.home[1], "1.94 kW");
  assert.equal(items.gap[1], "120 W");
  assert.equal(items.battery[2], "Charging · 68%");
  assert.equal(items.grid[2], "Importing");
  const reversed = values({ grid: -450, battery: 234, ups: null });
  assert.equal(reversed.grid[2], "Exporting");
  assert.equal(reversed.battery[2], "Discharging");
  assert.equal(reversed.gap[1], "—");
  assert.equal(reversed.home[1], "—");
  assert.equal(values({grid: 0}).grid[2], "Idle");
});
