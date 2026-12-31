/**
 * Explicit, bounded device copies of passages whose terms allow local storage.
 * Other translations are refused and never written.
 */
(function (global) {
  "use strict";

  const STORAGE_KEY = "christoday.readings.v1";
  const MAX_SAVED_READINGS = 30;
  const MAX_LIBRARY_BYTES = 500_000;
  const MAX_VERSES = 200;

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function plainText(value) {
    return String(value || "")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .trim();
  }

  function emptyLibrary() {
    return { items: {} };
  }

  function passageAllowed(translation) {
    return global.ChristoBible?.allowsLocalPassageStorage?.(translation) === true;
  }

  function keyFor(ymd, translation) {
    return `${ymd}:${translation}`;
  }

  function validPassage(value, translation) {
    const source = isRecord(value?.passage) ? value.passage : value;
    if (!isRecord(source) || !Array.isArray(source.verses)) return null;
    const verses = [];
    const coordinates = new Set();
    for (const verse of source.verses) {
      if (!isRecord(verse)) return null;
      const chapter = Number(verse.chapter);
      const number = Number(verse.verse);
      // Passage verses are already plain text. Re-parsing them as HTML changes
      // literal brackets and entity spellings every time the library is saved.
      const text = typeof verse.text === "string" ? verse.text.trim() : "";
      if (!Number.isInteger(chapter) || chapter < 1 || !Number.isInteger(number) || number < 1) return null;
      if (!text || text.length > 4000) return null;
      const coordinate = `${chapter}:${number}`;
      if (coordinates.has(coordinate)) return null;
      coordinates.add(coordinate);
      const row = { chapter, verse: number, text };
      const heading = typeof verse.heading === "string" ? verse.heading.trim() : "";
      if (heading) row.heading = heading.slice(0, 80);
      verses.push(row);
      if (verses.length > MAX_VERSES) return null;
    }
    if (!verses.length) return null;
    return { translation, verses };
  }

  function validYmd(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function hydrate(saved) {
    const library = emptyLibrary();
    const items = isRecord(saved?.items) ? saved.items : null;
    if (!items) return library;
    for (const value of Object.values(items)) {
      if (!isRecord(value) || !validYmd(value.ymd) || !passageAllowed(value.translation)) continue;
      const passage = validPassage(value, value.translation);
      if (!passage) continue;
      const id = keyFor(value.ymd, value.translation);
      if (!library.items[id] && Object.keys(library.items).length >= MAX_SAVED_READINGS) continue;
      library.items[id] = {
        ymd: value.ymd,
        translation: value.translation,
        ref: typeof value.ref === "string" ? plainText(value.ref).slice(0, 80) : "",
        bookKey: typeof value.bookKey === "string" ? value.bookKey : "",
        bookLabel: typeof value.bookLabel === "string" ? plainText(value.bookLabel).slice(0, 40) : "",
        savedAt: typeof value.savedAt === "string" ? value.savedAt : "",
        passage,
      };
    }
    return library;
  }

  function load(storage, { forUpdate = false } = {}) {
    try {
      if (storage === undefined) storage = global.localStorage;
      const raw = storage?.getItem(STORAGE_KEY);
      if (raw && raw.length > MAX_LIBRARY_BYTES) return emptyLibrary();
      return hydrate(raw ? JSON.parse(raw) : null);
    } catch {
      return forUpdate ? null : emptyLibrary();
    }
  }

  function save(library, storage) {
    try {
      if (storage === undefined) storage = global.localStorage;
      const raw = JSON.stringify(hydrate(library));
      if (raw.length > MAX_LIBRARY_BYTES) return false;
      storage.setItem(STORAGE_KEY, raw);
      return true;
    } catch {
      return false;
    }
  }

  function get(library, ymd, translation) {
    if (!passageAllowed(translation)) return null;
    return library?.items?.[keyFor(ymd, translation)] || null;
  }

  function put(library, entry) {
    const current = hydrate(library);
    if (!passageAllowed(entry?.translation)) {
      return { ok: false, reason: "not-permitted", library: current };
    }
    const passage = validPassage(entry, entry.translation);
    if (!validYmd(entry?.ymd) || !passage) {
      return { ok: false, reason: "invalid", library: current };
    }
    const id = keyFor(entry.ymd, entry.translation);
    if (!current.items[id] && Object.keys(current.items).length >= MAX_SAVED_READINGS) {
      return { ok: false, reason: "full", library: current };
    }
    const next = hydrate({
      items: {
        ...current.items,
        [id]: {
          ymd: entry.ymd,
          translation: entry.translation,
          ref: entry.ref,
          bookKey: entry.bookKey,
          bookLabel: entry.bookLabel,
          savedAt: entry.savedAt,
          passage,
        },
      },
    });
    if (JSON.stringify(next).length > MAX_LIBRARY_BYTES) {
      return { ok: false, reason: "too-large", library: current };
    }
    return { ok: true, library: next };
  }

  function remove(library, ymd, translation) {
    const next = hydrate(library);
    delete next.items[keyFor(ymd, translation)];
    return next;
  }

  function slotSummary(library) {
    const items = hydrate(library).items;
    const dates = [...new Set(Object.values(items).map((item) => item.ymd))].sort();
    const used = Object.keys(items).length;
    const summary = ` ${used} of ${MAX_SAVED_READINGS} offline slots used`;
    return used > 0 ? `${summary}: ${dates.join(", ")}.` : `${summary}.`;
  }

  function availability({ translation, saved, loaded, library } = {}) {
    const permitted = passageAllowed(translation);
    if (!permitted) {
      return {
        permitted: false,
        saved: false,
        text: `${translation} text is not stored. Offline, this reading stays reference-only.`,
      };
    }
    const kept = Boolean(saved);
    let text;
    if (kept && loaded === "saved") {
      text = `Showing the ${translation} copy saved on this device.`;
    } else if (kept) {
      text = `${translation} is saved on this device for offline.`;
    } else {
      text = `${translation} is not saved yet. Save this reading on this device.`;
    }
    if (library != null) text += slotSummary(library);
    return { permitted: true, saved: kept, text };
  }

  global.ChristoReadings = {
    STORAGE_KEY,
    MAX_SAVED_READINGS,
    MAX_LIBRARY_BYTES,
    empty: emptyLibrary,
    hydrate,
    load,
    save,
    get,
    put,
    remove,
    availability,
  };
})(typeof window !== "undefined" ? window : globalThis);
