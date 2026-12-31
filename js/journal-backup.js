/**
 * Private journal backup download and confirmed restore.
 * The file stays on device; nothing is uploaded.
 */
(function (global) {
  "use strict";

  function create(deps) {
    const $ = deps.$;

    function setBackupStatus(message) {
      const status = $("#backup-status");
      if (!status) return;
      status.hidden = !message;
      status.textContent = message;
    }

    function downloadBackup() {
      try {
        const state = deps.getExportState();
        const currentYmd = deps.getCurrentYmd();
        const backup = ChristoState.createBackup(state, undefined, currentYmd);
        const options = { type: "application/json" };
        let file = new Blob([JSON.stringify(backup, null, 2), "\n"], options);
        if (file.size > ChristoState.MAX_BACKUP_BYTES) {
          file = new Blob([JSON.stringify(backup)], options);
          if (file.size > ChristoState.MAX_BACKUP_BYTES) throw new Error("That backup is too large.");
        }
        const url = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = url;
        link.download = `christoday-backup-${ChristoSchedule.partsInSingapore().ymd}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        setBackupStatus("Backup downloaded.");
      } catch {
        setBackupStatus("Could not create a backup on this device.");
      }
    }

    function restoreConfirmMessage(summary) {
      const notes = summary.notes === 1 ? "1 journal note" : `${summary.notes} journal notes`;
      const readings = summary.completed === 1 ? "1 completed reading" : `${summary.completed} completed readings`;
      let coverage = `This backup contains ${notes} and ${readings}`;
      if (summary.firstYmd == null || summary.lastYmd == null) {
        coverage += ". This backup has no saved days.";
      } else if (summary.firstYmd === summary.lastYmd) {
        coverage += ` on ${summary.firstYmd}.`;
      } else {
        coverage += ` from ${summary.firstYmd} to ${summary.lastYmd}.`;
      }
      return `${coverage} This replaces, not merges, this device's history. Restore this backup?`;
    }

    let restoreGeneration = 0;
    async function restoreBackupFile(file) {
      const generation = ++restoreGeneration;
      if (file.size > ChristoState.MAX_BACKUP_BYTES) {
        setBackupStatus("That backup is too large.");
        return;
      }

      let restored;
      try {
        const text = await file.text();
        if (generation !== restoreGeneration) return;
        restored = ChristoState.parseBackup(text);
      } catch (error) {
        if (generation !== restoreGeneration) return;
        setBackupStatus(error?.message || "Could not read that backup.");
        return;
      }

      const confirmed = window.confirm(restoreConfirmMessage(ChristoState.summarizeBackup(restored)));
      if (!confirmed) {
        setBackupStatus("Restore cancelled. Your journal was not changed.");
        return;
      }

      deps.replaceState(restored);
      const state = deps.getState();
      deps.applyPassageSize(state.passageSize);
      deps.applyLineSpacing(state.lineSpacing);
      deps.applyFocus(state.readingFocus);
      deps.applyShareNotePreference(state.includeShareNote);
      const persisted = deps.saveState();
      const todayYmd = ChristoSchedule.partsInSingapore().ymd;
      const openYmd = ChristoState.restoreOpenYmd(
        restored,
        todayYmd,
        (ymd) => deps.getPlan() && ChristoSchedule.resolveReading(deps.getPlan(), ymd).kind === "reading"
      );
      await deps.renderDay(openYmd);
      if (generation !== restoreGeneration) return;
      setBackupStatus(
        persisted
          ? "Backup restored."
          : "Backup restored for this visit, but this device blocked permanent storage."
      );
    }

    function bind() {
      $("#btn-backup")?.addEventListener("click", downloadBackup);
      $("#btn-restore")?.addEventListener("click", () => $("#backup-file")?.click());
      $("#backup-file")?.addEventListener("change", async (event) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        input.value = "";
        if (file) await restoreBackupFile(file);
      });
    }

    return { bind, setBackupStatus };
  }

  global.ChristoJournalBackup = { create };
})(typeof window !== "undefined" ? window : globalThis);
