/** Persisted ChristoDay state boundary. */
(function (global) {
  "use strict";

  const STORAGE_KEY = "christoday.v1";
  const BACKUP_PRODUCT = "ChristoDay";
  const BACKUP_SCHEMA_VERSION = 1;
  const MAX_BACKUP_BYTES = 10_000_000;
  const TRANSLATIONS = new Set(["WEB", "ESV", "NKJV"]);

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function validTranslation(value, fallback = "WEB") {
    return TRANSLATIONS.has(value) ? value : fallback;
  }

  function validYmd(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function validPassageSize(value) {
    return value === "sm" || value === "lg" ? value : "md";
  }

  function validLineSpacing(value) {
    return value === "tight" || value === "open" ? value : "normal";
  }

  function defaultState() {
    return {
      translation: "WEB",
      days: {},
      passageSize: "md",
      lineSpacing: "normal",
      readingFocus: false,
      includeShareNote: false,
    };
  }

  function hydrateState(saved) {
    const hydrated = defaultState();
    if (!isRecord(saved)) return hydrated;
    hydrated.translation = validTranslation(saved.translation);
    hydrated.passageSize = validPassageSize(saved.passageSize);
    hydrated.lineSpacing = validLineSpacing(saved.lineSpacing);
    hydrated.readingFocus = saved.readingFocus === true;
    hydrated.includeShareNote = saved.includeShareNote === true;
    if (!isRecord(saved.days)) return hydrated;

    for (const [ymd, value] of Object.entries(saved.days)) {
      if (!validYmd(ymd) || !isRecord(value)) continue;
      const day = {
        completed: value.completed === true,
        journal: typeof value.journal === "string" ? value.journal : "",
        translation: validTranslation(value.translation, hydrated.translation),
      };
      if (typeof value.completedAt === "string") day.completedAt = value.completedAt;
      hydrated.days[ymd] = day;
    }
    return hydrated;
  }

  function mergeState(base, local, latest) {
    const merged = hydrateState(latest);
    for (const key of Object.keys(merged)) {
      if (key !== "days" && local[key] !== base[key]) merged[key] = local[key];
    }
    for (const ymd of Object.keys(base.days)) {
      if (!local.days[ymd]) delete merged.days[ymd];
    }
    for (const [ymd, day] of Object.entries(local.days)) {
      // Rendering creates a blank day, even before the first edit.
      const before = base.days[ymd] || blankDay(base.translation);
      for (const key of new Set([...Object.keys(before), ...Object.keys(day)])) {
        if (day[key] === before[key]) continue;
        const target = ensureDay(merged, ymd);
        if (key in day) target[key] = day[key];
        else delete target[key];
      }
    }
    return hydrateState(merged);
  }

  function loadState(storage, { forUpdate = false } = {}) {
    try {
      if (storage === undefined) storage = global.localStorage;
      const raw = storage?.getItem(STORAGE_KEY);
      return raw ? hydrateState(JSON.parse(raw)) : defaultState();
    } catch {
      return forUpdate ? null : defaultState();
    }
  }

  function saveState(state, storage) {
    try {
      if (storage === undefined) storage = global.localStorage;
      storage.setItem(STORAGE_KEY, JSON.stringify(hydrateState(state)));
      return true;
    } catch {
      return false;
    }
  }

  function lastDayYmd(state) {
    let latest = "";
    if (!isRecord(state?.days)) return latest;
    for (const ymd of Object.keys(state.days)) {
      if (validYmd(ymd) && ymd > latest) latest = ymd;
    }
    return latest;
  }

  function backupFocusYmd(state) {
    return validYmd(state?.currentYmd) ? state.currentYmd : lastDayYmd(state);
  }

  function restoreOpenYmd(state, todayYmd, isReadingYmd) {
    const today = validYmd(todayYmd) ? todayYmd : "";
    const focus = backupFocusYmd(state);
    if (focus && typeof isReadingYmd === "function" && isReadingYmd(focus)) return focus;
    return today;
  }

  function createBackup(state, exportedAt = new Date().toISOString(), currentYmd) {
    const backup = {
      product: BACKUP_PRODUCT,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt,
      state: hydrateState(state),
    };
    if (validYmd(currentYmd)) backup.currentYmd = currentYmd;
    return backup;
  }

  function parseBackup(raw) {
    if (typeof raw !== "string") throw new Error("Choose a valid JSON backup.");
    if (new Blob([raw]).size > MAX_BACKUP_BYTES) throw new Error("That backup is too large.");

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Choose a valid JSON backup.");
    }
    if (!isRecord(parsed) || parsed.product !== BACKUP_PRODUCT) {
      throw new Error("Choose a ChristoDay backup.");
    }
    if (parsed.schemaVersion !== BACKUP_SCHEMA_VERSION) {
      throw new Error("This file uses a newer backup format.");
    }
    if (!isRecord(parsed.state) || !isRecord(parsed.state.days)) {
      throw new Error("This backup is missing reading data.");
    }
    const state = hydrateState(parsed.state);
    if (validYmd(parsed.currentYmd)) state.currentYmd = parsed.currentYmd;
    return state;
  }

  function summarizeBackup(state) {
    const summary = { notes: 0, completed: 0, firstYmd: null, lastYmd: null };
    if (!isRecord(state) || !isRecord(state.days)) return summary;
    for (const [ymd, day] of Object.entries(state.days)) {
      if (summary.firstYmd === null || ymd < summary.firstYmd) summary.firstYmd = ymd;
      if (summary.lastYmd === null || ymd > summary.lastYmd) summary.lastYmd = ymd;
      if (!isRecord(day)) continue;
      if (typeof day.journal === "string" && day.journal.trim() !== "") summary.notes += 1;
      if (day.completed === true) summary.completed += 1;
    }
    return summary;
  }

  function blankDay(translation) {
    return { completed: false, journal: "", translation: validTranslation(translation) };
  }

  function ensureDay(state, ymd) {
    if (!isRecord(state.days)) state.days = {};
    if (!isRecord(state.days[ymd])) {
      state.days[ymd] = blankDay(state.translation);
    }
    return state.days[ymd];
  }

  global.ChristoState = {
    STORAGE_KEY,
    BACKUP_PRODUCT,
    BACKUP_SCHEMA_VERSION,
    MAX_BACKUP_BYTES,
    defaultState,
    hydrateState,
    loadState,
    mergeState,
    saveState,
    createBackup,
    parseBackup,
    summarizeBackup,
    backupFocusYmd,
    restoreOpenYmd,
    ensureDay,
    validYmd,
    validPassageSize,
    validLineSpacing,
  };
})(typeof window !== "undefined" ? window : globalThis);
