import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = { window: {}, Blob };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, "js/state.js"), "utf8"), sandbox);
vm.runInContext(readFileSync(join(root, "js/schedule.js"), "utf8"), sandbox);
const stateApi = sandbox.window.ChristoState;
const scheduleApi = sandbox.window.ChristoSchedule;
const plan = JSON.parse(readFileSync(join(root, "data/segments.json"), "utf8"));
assert.equal(scheduleApi.validatePlan(plan).ok, true);
const isReadingYmd = (ymd) => scheduleApi.resolveReading(plan, ymd).kind === "reading";
const todayYmd = "2026-09-11";

assert.equal(stateApi.validYmd("2028-02-29"), true);
assert.equal(stateApi.validYmd("2027-02-29"), false);
assert.equal(stateApi.validYmd("2026-13-01"), false);

assert.deepEqual(
  JSON.parse(JSON.stringify(stateApi.hydrateState(null))),
  {
    translation: "WEB",
    days: {},
    passageSize: "md",
    lineSpacing: "normal",
    readingFocus: false,
    includeShareNote: false,
  }
);

const hydrated = stateApi.hydrateState({
  translation: "ESV",
  days: {
    "2026-08-09": {
      completed: true,
      journal: "Saw Christ clearly.",
      translation: "NKJV",
      completedAt: "2026-08-09T01:00:00.000Z",
    },
    "bad-date": { completed: true },
    "2026-02-30": { completed: true },
    "2026-08-10": null,
  },
});
assert.equal(hydrated.translation, "ESV");
assert.deepEqual(Object.keys(hydrated.days), ["2026-08-09"]);
assert.equal(hydrated.days["2026-08-09"].journal, "Saw Christ clearly.");
assert.equal(hydrated.days["2026-08-09"].completed, true);

const malformed = stateApi.hydrateState({ translation: "INVALID", days: "broken" });
assert.equal(malformed.translation, "WEB");
assert.equal(malformed.passageSize, "md");
assert.deepEqual(Object.keys(malformed.days), []);

assert.equal(stateApi.validPassageSize("lg"), "lg");
assert.equal(stateApi.validPassageSize("huge"), "md");
assert.equal(
  stateApi.hydrateState({ translation: "ESV", passageSize: "sm", days: {} }).passageSize,
  "sm"
);
assert.equal(stateApi.validLineSpacing("open"), "open");
assert.equal(stateApi.validLineSpacing("wide"), "normal");
assert.equal(stateApi.hydrateState({ lineSpacing: "tight" }).lineSpacing, "tight");
assert.equal(stateApi.hydrateState({ readingFocus: true }).readingFocus, true);
assert.equal(stateApi.hydrateState({ readingFocus: "yes" }).readingFocus, false);
assert.equal(stateApi.hydrateState({ includeShareNote: true }).includeShareNote, true);
assert.equal(stateApi.hydrateState({ includeShareNote: "yes" }).includeShareNote, false);
assert.equal(stateApi.hydrateState(null).includeShareNote, false);

const created = stateApi.ensureDay(malformed, "2026-08-11");
assert.deepEqual(JSON.parse(JSON.stringify(created)), {
  completed: false,
  journal: "",
  translation: "WEB",
});

const corruptStorage = { getItem: () => "{bad-json" };
assert.deepEqual(
  JSON.parse(JSON.stringify(stateApi.loadState(corruptStorage))),
  {
    translation: "WEB",
    days: {},
    passageSize: "md",
    lineSpacing: "normal",
    readingFocus: false,
    includeShareNote: false,
  }
);

Object.defineProperty(sandbox.window, "localStorage", {
  get() { throw new Error("storage access denied"); },
});
assert.deepEqual(
  JSON.parse(JSON.stringify(stateApi.loadState())),
  JSON.parse(JSON.stringify(stateApi.defaultState())),
  "denied storage getter must leave startup usable"
);
assert.equal(stateApi.saveState(hydrated), false, "denied storage getter must report failed save");

let saved;
assert.equal(stateApi.saveState(hydrated, { setItem: (_key, value) => { saved = value; } }), true);
assert.equal(JSON.parse(saved).days["2026-08-09"].completed, true);

assert.equal(
  stateApi.saveState(hydrated, { setItem: () => { throw new Error("quota exceeded"); } }),
  false
);

const exportedAt = "2026-09-11T00:00:00.000Z";
const backup = stateApi.createBackup(hydrated, exportedAt);
assert.equal(backup.product, "ChristoDay");
assert.equal(backup.schemaVersion, 1);
assert.equal(backup.exportedAt, exportedAt);
assert.equal(backup.state.days["2026-08-09"].journal, "Saw Christ clearly.");
assert.deepEqual(
  JSON.parse(JSON.stringify(stateApi.parseBackup(JSON.stringify(backup)))),
  JSON.parse(JSON.stringify(hydrated))
);
assert.throws(() => stateApi.parseBackup("{bad-json"), /valid JSON/);
assert.throws(
  () => stateApi.parseBackup(JSON.stringify({ ...backup, product: "AnotherApp" })),
  /ChristoDay backup/
);
assert.throws(
  () => stateApi.parseBackup(JSON.stringify({ ...backup, schemaVersion: 2 })),
  /newer backup format/
);
assert.throws(
  () => stateApi.parseBackup(JSON.stringify({ ...backup, state: null })),
  /missing reading data/
);
assert.throws(() => stateApi.parseBackup(" ".repeat(stateApi.MAX_BACKUP_BYTES + 1)), /too large/);

// Exercise the bound download and file-input handlers without browser storage quotas.
assert.equal(stateApi.MAX_BACKUP_BYTES, 10_000_000);
const handlers = {};
const status = {};
let journalState;
let download;
Object.assign(sandbox, {
  ChristoState: stateApi,
  ChristoSchedule: scheduleApi,
  URL: {
    createObjectURL(file) { download = file; return "blob:backup"; },
    revokeObjectURL() {},
  },
  document: {
    createElement: () => ({ click() {}, remove() {} }),
    body: { appendChild() {} },
  },
  setTimeout: (callback) => callback(),
});
sandbox.window.confirm = () => true;
vm.runInContext(readFileSync(join(root, "js/journal-backup.js"), "utf8"), sandbox);
sandbox.window.ChristoJournalBackup.create({
  $: (id) => id === "#backup-status" ? status : {
    addEventListener(type, callback) { handlers[id] = callback; },
  },
  getState: () => journalState,
  getExportState: () => journalState,
  getCurrentYmd: () => todayYmd,
  replaceState: (value) => { journalState = value; },
  getPlan: () => plan,
  applyPassageSize() {},
  applyLineSpacing() {},
  applyFocus() {},
  applyShareNotePreference() {},
  saveState: () => false,
  renderDay() {},
}).bind();

function exportJournal(state) {
  journalState = state;
  download = undefined;
  handlers["#btn-backup"]();
  return download;
}

function importJournal(file) {
  return handlers["#backup-file"]({ currentTarget: { files: [file] } });
}

async function roundTrip(state) {
  const file = exportJournal(state);
  assert.equal(status.textContent, "Backup downloaded.");
  journalState = null;
  await importJournal(file);
  assert.match(status.textContent, /restored for this visit/);
  assert.deepEqual(journalState, Object.assign(stateApi.hydrateState(state), { currentYmd: todayYmd }));
  return file;
}

const smallFile = await roundTrip(hydrated);
assert.ok((await smallFile.text()).startsWith('{\n  "product"'));
const chinese = stateApi.defaultState();
for (let i = 0; i < 100; i++) {
  const date = new Date(Date.UTC(2026, 5, 15 + i)).toISOString().slice(0, 10);
  chinese.days[date] = { journal: "恩".repeat(3500) + i, translation: "WEB", completed: true };
}
const chineseFile = await roundTrip(chinese);
assert.ok(chineseFile.size > 1_050_000 && chineseFile.size < 1_070_000);
assert.ok((await chineseFile.text()).includes("\n"));

const boundary = stateApi.defaultState();
const entry = { journal: "恩".repeat(3_300_000), translation: "WEB", completed: false };
boundary.days[todayYmd] = entry;
const compact = () => JSON.stringify(stateApi.createBackup(boundary, exportedAt, todayYmd));
entry.journal += "x".repeat(stateApi.MAX_BACKUP_BYTES - Buffer.byteLength(compact()));
const compactFile = await roundTrip(boundary);
assert.equal(compactFile.size, stateApi.MAX_BACKUP_BYTES);
assert.ok(!(await compactFile.text()).includes("\n"));

entry.journal += "x";
assert.equal(exportJournal(boundary), undefined);
assert.equal(status.textContent, "Could not create a backup on this device.");
const oversized = compact();
assert.equal(Buffer.byteLength(oversized), stateApi.MAX_BACKUP_BYTES + 1);
assert.throws(() => stateApi.parseBackup(oversized), /too large/);
await importJournal(new Blob([oversized]));
assert.equal(status.textContent, "That backup is too large.");
assert.equal(journalState, boundary);

const datedBackup = stateApi.createBackup(hydrated, exportedAt, "2026-06-16");
assert.equal(datedBackup.currentYmd, "2026-06-16");
assert.equal(datedBackup.state.currentYmd, undefined);
assert.equal(stateApi.parseBackup(JSON.stringify(datedBackup)).currentYmd, "2026-06-16");
assert.equal(stateApi.createBackup(hydrated, exportedAt, "2026-02-30").currentYmd, undefined);
assert.equal(stateApi.parseBackup(JSON.stringify(backup)).currentYmd, undefined);

const restoredWithFocus = stateApi.parseBackup(JSON.stringify({
  ...backup,
  currentYmd: "2026-06-16",
  state: {
    ...backup.state,
    days: {
      ...backup.state.days,
      "2026-06-20": { completed: false, journal: "Weekend note", translation: "WEB" },
    },
  },
}));
assert.equal(stateApi.backupFocusYmd(restoredWithFocus), "2026-06-16");
assert.equal(stateApi.restoreOpenYmd(restoredWithFocus, todayYmd, isReadingYmd), "2026-06-16");

const lastDayOnly = stateApi.hydrateState({
  days: {
    "2026-06-15": { journal: "Jude" },
    "2026-06-16": { journal: "Matthew" },
  },
});
assert.equal(stateApi.backupFocusYmd(lastDayOnly), "2026-06-16");
assert.equal(stateApi.restoreOpenYmd(lastDayOnly, todayYmd, isReadingYmd), "2026-06-16");

assert.equal(
  stateApi.restoreOpenYmd({ currentYmd: "2026-06-20", days: lastDayOnly.days }, todayYmd, isReadingYmd),
  todayYmd
);
assert.equal(
  stateApi.restoreOpenYmd({ currentYmd: "2026-06-14", days: { "2026-06-16": { journal: "Matthew" } } }, todayYmd, isReadingYmd),
  todayYmd
);
assert.equal(
  stateApi.restoreOpenYmd({ days: { "2026-06-20": { journal: "Rest" } } }, todayYmd, isReadingYmd),
  todayYmd
);
assert.equal(stateApi.restoreOpenYmd({ days: {} }, todayYmd, isReadingYmd), todayYmd);
assert.equal(
  stateApi.restoreOpenYmd({ currentYmd: "not-a-date", days: lastDayOnly.days }, todayYmd, isReadingYmd),
  "2026-06-16"
);

let savedAfterRestore;
const restoredDated = stateApi.parseBackup(JSON.stringify(datedBackup));
assert.equal(restoredDated.currentYmd, "2026-06-16");
assert.equal(
  stateApi.saveState(restoredDated, { setItem: (_key, value) => { savedAfterRestore = value; } }),
  true
);
assert.equal(JSON.parse(savedAfterRestore).currentYmd, undefined);
assert.equal(JSON.parse(savedAfterRestore).days["2026-08-09"].journal, "Saw Christ clearly.");

const summarized = JSON.parse(JSON.stringify(stateApi.summarizeBackup({
  days: {
    "2026-08-10": { journal: "Second note", completed: false },
    "2026-06-16": { journal: "", completed: true },
    "2026-07-01": { journal: "   \n\t", completed: false },
    "2026-09-02": { journal: "Third note", completed: true },
    "2026-06-01": { journal: "First note", completed: 1 },
  },
})));
assert.deepEqual(summarized, {
  notes: 3,
  completed: 2,
  firstYmd: "2026-06-01",
  lastYmd: "2026-09-02",
});
assert.deepEqual(JSON.parse(JSON.stringify(stateApi.summarizeBackup({ days: {} }))), {
  notes: 0,
  completed: 0,
  firstYmd: null,
  lastYmd: null,
});
assert.deepEqual(JSON.parse(JSON.stringify(stateApi.summarizeBackup(null))), {
  notes: 0,
  completed: 0,
  firstYmd: null,
  lastYmd: null,
});
assert.deepEqual(JSON.parse(JSON.stringify(stateApi.summarizeBackup({}))), {
  notes: 0,
  completed: 0,
  firstYmd: null,
  lastYmd: null,
});



const migrated = stateApi.loadState({ getItem: () => JSON.stringify({ translation: "NIV", days: {
  "2026-06-16": { translation: "NIV", journal: "Keep this note", completed: true },
} }) });
assert.equal(migrated.translation, "WEB");
assert.equal(migrated.days["2026-06-16"].translation, "WEB");
assert.equal(migrated.days["2026-06-16"].journal, "Keep this note");
assert.equal(migrated.days["2026-06-16"].completed, true);

{
  const { defaultState, ensureDay, hydrateState, mergeState } = stateApi;
  const first = "2026-12-31";
  const second = "2026-12-28";
  const base = defaultState();
  const local = defaultState();
  const latest = defaultState();
  ensureDay(local, first).journal = "Thursday";
  local.passageSize = "lg";
  ensureDay(latest, second).journal = "Monday";
  latest.lineSpacing = "open";
  const remoteDay = ensureDay(latest, first);
  remoteDay.completed = true;
  remoteDay.completedAt = "2026-12-31T00:00:00Z";
  remoteDay.translation = "ESV";

  const merged = mergeState(base, local, latest);
  assert.equal(merged.days[first].journal, "Thursday");
  assert.equal(merged.days[first].completed, true);
  assert.equal(merged.days[first].translation, "ESV");
  assert.equal(merged.days[second].journal, "Monday");
  assert.equal(merged.lineSpacing, "open");
  assert.equal(merged.passageSize, "lg");
  assert.equal(remoteDay.journal, "");
  assert.equal(local.days[first].completed, false);

  const edits = hydrateState(merged);
  edits.days[first].completed = false;
  delete edits.days[first].completedAt;
  delete edits.days[second];
  const concurrent = hydrateState(merged);
  concurrent.days[first].journal = "Updated elsewhere";
  const cleared = mergeState(merged, edits, concurrent);
  assert.equal(cleared.days[first].journal, "Updated elsewhere");
  assert.equal(cleared.days[first].completed, false);
  assert.equal("completedAt" in cleared.days[first], false);
  assert.equal(second in cleared.days, false);

  // A stale tab changing only a setting must not resurrect removed days.
  const stale = hydrateState(merged);
  stale.readingFocus = true;
  assert.deepEqual(mergeState(merged, stale, defaultState()).days, defaultState().days);
  const denied = { getItem() { throw new Error("denied"); } };
  assert.equal(stateApi.loadState(denied, { forUpdate: true }), null);
  assert.deepEqual(stateApi.loadState(denied), defaultState());
}

console.log("test-state.mjs: multi-tab merges, hydration, persistence, backup, summary, focus, spacing, and restore-navigation cases ok");
