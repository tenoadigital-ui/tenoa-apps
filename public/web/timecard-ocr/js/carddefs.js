(function (global) {
  "use strict";

  const CARD_KINDS = {
    C20: {
      id: "C20",
      label: "SEIKO C20カード",
      widthCm: 7.4,
      heightCm: 16.0,
      colPitchCm: 1.04,
      rowPitchCm: 0.52,
      dataTopCm: 5.6,
    },
    E: {
      id: "E",
      label: "Eカード",
      widthCm: 7.32,
      heightCm: 16.0,
      colPitchCm: 1.02,
      rowPitchCm: 0.51,
      dataTopCm: 5.8,
    },
  };

  function range(a, b) {
    const out = [];
    for (let i = a; i <= b; i++) out.push(i);
    return out;
  }

  function facesOf(kindId) {
    if (kindId === "C20") {
      return [
        { kind: "C20", index: 0, title: "表（21日〜翌4日）", rowDays: range(21, 31).concat(range(1, 4)) },
        { kind: "C20", index: 1, title: "裏（5日〜20日）", rowDays: range(5, 20) },
      ];
    }
    return [
      { kind: "E", index: 0, title: "前半（1日〜15日）", rowDays: [null].concat(range(1, 15)) },
      { kind: "E", index: 1, title: "後半（16日〜月末）", rowDays: range(16, 31) },
    ];
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function plusMonth(year, month, delta) {
    const idx = year * 12 + (month - 1) + delta;
    return { year: Math.floor(idx / 12), month: ((idx % 12) + 12) % 12 + 1 };
  }

  function makeDate(year, month, day) {
    const ms = Date.UTC(year, month - 1, day);
    const d = new Date(ms);
    const epochDay = Math.floor(ms / 86400000);
    // 0=Sun..6=Sat -> 0=Mon..6=Sun
    const dow = (d.getUTCDay() + 6) % 7;
    return { year, month, day, epochDay, dow };
  }

  function dateOf(kindId, day, year, month, startDay, endDay) {
    if (day == null) return null;
    const lenBase = daysInMonth(year, month);
    const effStart = Math.min(startDay, lenBase);
    const endYm = endDay < startDay ? plusMonth(year, month, 1) : { year, month };
    const lenEnd = daysInMonth(endYm.year, endYm.month);
    const effEnd = Math.min(endDay, lenEnd);

    if (endYm.year === year && endYm.month === month) {
      return day >= effStart && day <= effEnd ? makeDate(year, month, day) : null;
    }
    if (day >= effStart && day <= lenBase) {
      return makeDate(year, month, day);
    }
    if (day >= 1 && day <= effEnd) {
      return makeDate(endYm.year, endYm.month, day);
    }
    return null;
  }

  function periodBounds(year, month, startDay, endDay) {
    const lenBase = daysInMonth(year, month);
    const start = makeDate(year, month, Math.min(startDay, lenBase));
    const endYm = endDay < startDay ? plusMonth(year, month, 1) : { year, month };
    const lenEnd = daysInMonth(endYm.year, endYm.month);
    const end = makeDate(endYm.year, endYm.month, Math.min(endDay, lenEnd));
    return { start, end };
  }

  function dateLabel(kindId, day, year, month, startDay, endDay) {
    const d = dateOf(kindId, day, year, month, startDay, endDay);
    if (!d) return `${day}日`;
    const wd = "月火水木金土日"[d.dow];
    return `${d.month}/${d.day}(${wd})`;
  }

  const HM_RE = /^(\d{1,2}):(\d{2})$/;

  function normalizeHmInput(raw) {
    if (!raw) return "";
    let out = "";
    const trimmed = String(raw).trim();
    for (let i = 0; i < trimmed.length; i++) {
      const code = trimmed.charCodeAt(i);
      if (code >= 0xff10 && code <= 0xff19) {
        out += String.fromCharCode(0x30 + (code - 0xff10));
      } else if (code === 0xff1a) {
        out += ":";
      } else {
        out += trimmed[i];
      }
    }
    return out;
  }

  function parseHm(text) {
    const m = HM_RE.exec(normalizeHmInput(text));
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const mi = parseInt(m[2], 10);
    return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 ? h * 60 + mi : null;
  }

  function formatHm(minutes) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h}:${String(m).padStart(2, "0")}`;
  }

  function workTime(times) {
    const first = parseHm(times[0]);
    const second = parseHm(times[1]);
    const third = parseHm(times[2]);
    const fourth = parseHm(times[3]);
    if (first !== null && fourth !== null && second === null && third === null) {
      return fourth >= first ? { minutes: fourth - first, incomplete: false } : { minutes: 0, incomplete: true };
    }
    let total = 0;
    let incomplete = false;
    let any = false;
    const pairs = [[0, 1], [2, 3]];
    for (const [ia, ib] of pairs) {
      const a = parseHm(times[ia]);
      const b = parseHm(times[ib]);
      if (a === null && b === null) continue;
      any = true;
      if (a !== null && b !== null && b >= a) total += b - a;
      else incomplete = true;
    }
    return { minutes: any ? total : 0, incomplete };
  }

  const ORDER_NOTE = "order";

  function recheckRowOrder(row) {
    const times = row.cells.map((c) => parseHm(c.text));
    const bad = [false, false, false, false];
    let prev = -1;
    let prevIndex = -1;
    for (let j = 0; j < 4; j++) {
      const t = times[j];
      if (t === null) continue;
      if (prevIndex >= 0 && t < prev) {
        bad[j] = true;
        bad[prevIndex] = true;
      }
      prev = t;
      prevIndex = j;
    }
    row.cells.forEach((cell, j) => {
      if (bad[j]) {
        cell.flagged = true;
        cell.note = ORDER_NOTE;
      } else if (cell.note === ORDER_NOTE || cell.note === "時刻の順番が合いません") {
        cell.flagged = false;
        cell.note = "";
      }
    });
  }

  function safeFileName(raw) {
    let s = String(raw || "")
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .replace(/^[.\s\u3000]+|[.\s\u3000]+$/g, "");
    if (s.length > 40) s = s.slice(0, 40);
    if (!s) return global.I18n && global.I18n.getLang() === "en" ? "NoName" : "氏名なし";
    return s;
  }

  function folderName(year, month) {
    if (global.I18n && global.I18n.folderName) return global.I18n.folderName(year, month);
    return `${year}年${month}月`;
  }

  function excelFileName(month, employee) {
    if (global.I18n && global.I18n.excelFileName) return global.I18n.excelFileName(month, employee);
    return `${month}月_${safeFileName(employee)}.xlsx`;
  }

  global.CardDefs = {
    CARD_KINDS,
    ORDER_NOTE,
    facesOf,
    daysInMonth,
    plusMonth,
    makeDate,
    dateOf,
    periodBounds,
    dateLabel,
    normalizeHmInput,
    parseHm,
    formatHm,
    workTime,
    recheckRowOrder,
    safeFileName,
    folderName,
    excelFileName,
  };
})(typeof self !== "undefined" ? self : window);
