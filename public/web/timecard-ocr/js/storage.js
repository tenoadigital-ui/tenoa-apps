(function (global) {
  "use strict";

  const DB_NAME = "timecard_ocr_web_db";
  const DB_VERSION = 1;
  const STORE_FILES = "files";
  const LAST_ZIP_FILE_KEY = "__last_zip__";

  const KEYS = {
    START_DAY: "tc_period_start_day",
    END_DAY: "tc_period_end_day",
    NAME: "tc_name",
    RECENT_NAMES: "tc_recent_names",
    SESSION: "tc_session",
    LAST_ZIP: "tc_last_zip",
  };

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function putFile(key, bytes) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, "readwrite");
      tx.objectStore(STORE_FILES).put(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  async function getFile(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, "readonly");
      const req = tx.objectStore(STORE_FILES).get(key);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  }

  async function deleteFile(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, "readwrite");
      tx.objectStore(STORE_FILES).delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  async function clearSessionFilesOnly() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, "readwrite");
      const store = tx.objectStore(STORE_FILES);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (cursor.key !== LAST_ZIP_FILE_KEY) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  function fileKey(year, month, fileName) {
    return `${year}-${month}/${fileName}`;
  }

  const Storage = {
    getPeriod() {
      const s = parseInt(localStorage.getItem(KEYS.START_DAY), 10);
      const e = parseInt(localStorage.getItem(KEYS.END_DAY), 10);
      return {
        startDay: Number.isFinite(s) && s >= 1 && s <= 31 ? s : 21,
        endDay: Number.isFinite(e) && e >= 1 && e <= 31 ? e : 20,
      };
    },

    savePeriod(startDay, endDay) {
      localStorage.setItem(KEYS.START_DAY, String(startDay));
      localStorage.setItem(KEYS.END_DAY, String(endDay));
    },

    getName() {
      return localStorage.getItem(KEYS.NAME) || "";
    },

    saveName(name) {
      localStorage.setItem(KEYS.NAME, name || "");
    },

    loadRecentNames() {
      try {
        const raw = localStorage.getItem(KEYS.RECENT_NAMES);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
      } catch {
        return [];
      }
    },

    addRecentName(name) {
      const clean = String(name || "").trim();
      if (!clean) return this.loadRecentNames();
      const next = [clean].concat(this.loadRecentNames().filter((n) => n !== clean)).slice(0, 8);
      localStorage.setItem(KEYS.RECENT_NAMES, JSON.stringify(next));
      return next;
    },

    async saveExcelFile(year, month, fileName, bytes) {
      await putFile(fileKey(year, month, fileName), bytes);
    },

    async getExcelFile(year, month, fileName) {
      return await getFile(fileKey(year, month, fileName));
    },

    saveSessionMeta(year, month, entries) {
      if (!entries || entries.length === 0) {
        localStorage.removeItem(KEYS.SESSION);
      } else {
        localStorage.setItem(KEYS.SESSION, JSON.stringify({ year, month, entries }));
      }
    },

    async loadSession() {
      try {
        const raw = localStorage.getItem(KEYS.SESSION);
        if (!raw) return null;
        const obj = JSON.parse(raw);
        if (!obj || !Array.isArray(obj.entries)) return null;
        const valid = [];
        for (const e of obj.entries) {
          const data = await getFile(fileKey(obj.year, obj.month, e.fileName));
          if (data) valid.push({ employee: e.employee, fileName: e.fileName });
        }
        if (valid.length === 0) {
          localStorage.removeItem(KEYS.SESSION);
          return null;
        }
        return { year: obj.year, month: obj.month, entries: valid };
      } catch {
        return null;
      }
    },

    async clearSession() {
      localStorage.removeItem(KEYS.SESSION);
      localStorage.removeItem(KEYS.NAME);
      try {
        await clearSessionFilesOnly();
      } catch {
        // ignore
      }
    },

    async saveLastZip(zipName, count, bytes) {
      await putFile(LAST_ZIP_FILE_KEY, bytes);
      localStorage.setItem(KEYS.LAST_ZIP, JSON.stringify({ zipName, count }));
    },

    async loadLastZip() {
      try {
        const raw = localStorage.getItem(KEYS.LAST_ZIP);
        if (!raw) return null;
        const meta = JSON.parse(raw);
        if (!meta || !meta.zipName) return null;
        const bytes = await getFile(LAST_ZIP_FILE_KEY);
        if (!bytes) {
          localStorage.removeItem(KEYS.LAST_ZIP);
          return null;
        }
        return { zipName: meta.zipName, count: meta.count || 0, bytes };
      } catch {
        return null;
      }
    },

    async clearLastZip() {
      localStorage.removeItem(KEYS.LAST_ZIP);
      try {
        await deleteFile(LAST_ZIP_FILE_KEY);
      } catch {
        // ignore
      }
    },

    async shareOrDownload(fileName, bytes, mimeType, title) {
      const blob = new Blob([bytes], { type: mimeType });
      // Try native Web Share API with file (works great on iOS Safari 15+ and Android Chrome)
      try {
        if (typeof File !== "undefined" && navigator.canShare && navigator.share) {
          const file = new File([blob], fileName, { type: mimeType });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: title || fileName });
            return "shared";
          }
        }
      } catch (err) {
        if (err && err.name === "AbortError") {
          return "cancelled";
        }
        // Fall through to direct download
      }

      // Direct browser download fallback
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      return "downloaded";
    },
  };

  global.AppStorage = Storage;
})(window);
