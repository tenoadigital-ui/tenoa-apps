(function (global) {
  "use strict";

  let cachedTemplateBytes = null;

  const EN_SHARED_STRINGS = {
    "勤務表": "Timesheet",
    "氏名": "Name",
    "日にち": "Day",
    "曜日": "DOW",
    "出勤": "Clock In",
    "休憩終わり": "Break End",
    "休憩はじめ": "Break Start",
    "退勤": "Clock Out",
    "残業時間": "Overtime",
    "勤務時間": "Work Hrs",
    "月集計": "Monthly Total",
    "年": "Year",
    "月分": "Month",
    "１週目集計": "Week 1 Total",
    "２週目集計": "Week 2 Total",
    "３週目集計": "Week 3 Total",
    "４週目集計": "Week 4 Total",
    "５週目集計": "Week 5 Total",
    "時間": "Hours",
    "基準労働時間(週)": "Std Hrs (Week)",
    "基準労働時間(日)": "Std Hrs (Day)",
    "日数": "Days",
    "1週勤務日数": "Wk 1 Days",
    "2週勤務日数": "Wk 2 Days",
    "3週勤務日数": "Wk 3 Days",
    "4週勤務日数": "Wk 4 Days",
    "0週勤務日数": "Wk 5 Days",
    "合計勤務日数": "Total Days",
  };

  function msg(key, params, fallback) {
    return global.I18n ? global.I18n.t(key, params) : fallback;
  }

  async function loadTemplateBytes() {
    if (cachedTemplateBytes) return cachedTemplateBytes;
    const res = await fetch("./data/template_kintai.xlsx");
    if (!res.ok) throw new Error(msg("errTemplateLoad", null, "Could not load Excel template."));
    cachedTemplateBytes = new Uint8Array(await res.arrayBuffer());
    return cachedTemplateBytes;
  }

  function escXml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function localizeSharedStringsToEn(xml) {
    return xml.replace(/<si><t>([^<]*)<\/t>[\s\S]*?<\/si>/g, (full, text) => {
      const en = EN_SHARED_STRINGS[text];
      return en ? `<si><t>${escXml(en)}</t></si>` : full;
    });
  }

  function replaceCell(xml, ref, build) {
    const exactRe = new RegExp(`<c r="${ref}"([^>]*?)(/>|>.*?</c>)`, "s");
    const m = exactRe.exec(xml);
    if (!m) throw new Error(msg("errTemplateCell", { ref }, `Template is missing cell ${ref}`));
    const attrs = m[1].replace(/\s+t="[^"]*"/g, "");
    return xml.slice(0, m.index) + build(attrs) + xml.slice(m.index + m[0].length);
  }

  function setRaw(xml, ref, value) {
    return replaceCell(xml, ref, (a) => `<c r="${ref}"${a}><v>${value}</v></c>`);
  }

  function setText(xml, ref, text) {
    return replaceCell(xml, ref, (a) => `<c r="${ref}"${a} t="inlineStr"><is><t>${escXml(text)}</t></is></c>`);
  }

  function mapStamps(t) {
    const idx = [];
    for (let i = 0; i < 4; i++) if (t[i] !== null) idx.push(i);
    if (idx.length === 2) {
      const a = idx[0];
      const b = idx[1];
      if (a % 2 === 0 && b % 2 === 1) return [t[a], null, null, t[b]];
    }
    return [t[0], t[1], t[2], t[3]];
  }

  function rowOf(k) {
    return k >= 0 && k <= 33 ? 3 + 8 * Math.floor(k / 7) + (k % 7) : null;
  }

  async function buildExcel(model) {
    const CD = global.CardDefs;
    const fflate = global.fflate;
    if (!fflate) throw new Error(msg("errZipLib", null, "ZIP library is not loaded."));

    const tplBytes = await loadTemplateBytes();
    const entries = fflate.unzipSync(tplBytes);
    const dec = new TextDecoder("utf-8");
    const enc = new TextEncoder();

    const { start, end } = CD.periodBounds(model.year, model.month, model.startDay, model.endDay);
    const g1 = model.month;
    const e1 = model.year;

    const daysMap = new Map();
    for (const faceIdx of Object.keys(model.faces)) {
      const reading = model.faces[faceIdx];
      if (!reading) continue;
      for (const row of reading.rows) {
        if (row.day == null) continue;
        const date = CD.dateOf(model.kind, row.day, model.year, model.month, model.startDay, model.endDay);
        if (!date) continue;
        const times = row.cells.map((c) => CD.parseHm(c.text));
        if (times.some((v) => v !== null)) {
          daysMap.set(date.epochDay, { date, times });
        }
      }
    }
    const sortedDays = Array.from(daysMap.values()).sort((a, b) => a.date.epochDay - b.date.epochDay);

    let sheet = dec.decode(entries["xl/worksheets/sheet1.xml"]);
    let workbook = dec.decode(entries["xl/workbook.xml"]);

    sheet = sheet.replace("<f>I1+1</f>", `<f>DATE(E1,G1,${start.day})</f>`);
    sheet = setRaw(sheet, "E1", String(e1));
    sheet = setRaw(sheet, "G1", String(g1));
    if (model.name && model.name.trim()) {
      sheet = setText(sheet, "C1", model.name.trim());
    }

    let written = 0;
    const incomplete = [];
    const outside = [];
    const cols = ["C", "D", "E", "F"];
    for (const { date, times } of sortedDays) {
      const k = date.epochDay - start.epochDay;
      const row = rowOf(k);
      if (row === null) {
        outside.push(`${date.month}/${date.day}`);
        continue;
      }
      const count = times.filter((v) => v !== null).length;
      if (count % 2 === 1) incomplete.push(`${date.month}/${date.day}`);
      const values = mapStamps(times);
      for (let i = 0; i < 4; i++) {
        if (values[i] !== null) {
          sheet = setRaw(sheet, `${cols[i]}${row}`, (values[i] / 1440.0).toFixed(12));
        }
      }
      written++;
    }

    sheet = sheet.replace(/(<f[^>]*>[^<]*<\/f>|<f[^>]*\/>)<v>[^<]*<\/v>/g, "$1");
    workbook = workbook.replace('<calcPr calcId="191029"/>', '<calcPr calcId="191029" fullCalcOnLoad="1"/>');

    entries["xl/worksheets/sheet1.xml"] = enc.encode(sheet);
    entries["xl/workbook.xml"] = enc.encode(workbook);

    const I18n = global.I18n;
    const isEn = I18n && I18n.getLang() === "en";
    if (isEn) {
      if (entries["xl/sharedStrings.xml"]) {
        const ss = dec.decode(entries["xl/sharedStrings.xml"]);
        entries["xl/sharedStrings.xml"] = enc.encode(localizeSharedStringsToEn(ss));
      }
      if (entries["xl/styles.xml"]) {
        const st = dec.decode(entries["xl/styles.xml"]);
        entries["xl/styles.xml"] = enc.encode(st.replace('formatCode="aaa"', 'formatCode="[$-en-US]ddd"'));
      }
    }

    const outBytes = fflate.zipSync(entries, { level: 6 });

    const sep = isEn ? ", " : "、";
    let message = I18n
      ? I18n.t("xlsxSummary", { written, sm: start.month, sd: start.day, em: end.month, ed: end.day, g1 })
      : `${written}日ぶんを書き込みました。期間: ${start.month}/${start.day}〜${end.month}/${end.day}（Excelの「月分」は ${g1}月分）。`;
    if (incomplete.length > 0) {
      message += I18n
        ? I18n.t("xlsxIncomplete", { days: incomplete.join(sep) })
        : `\n片方だけの打刻（勤務時間が正しく出ません）: ${incomplete.join("、")}`;
    }
    if (outside.length > 0) {
      message += I18n
        ? I18n.t("xlsxOutside", { days: outside.join(sep) })
        : `\n雛形の期間に入らない日: ${outside.join("、")}`;
    }
    return { bytes: outBytes, message };
  }

  async function buildZip(year, month, entries, getBytesFn, onProgress) {
    const fflate = global.fflate;
    const folder = global.I18n ? global.I18n.folderName(year, month) : global.CardDefs.folderName(year, month);
    const zipObj = {};
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const bytes = await getBytesFn(e.fileName);
      if (!bytes) throw new Error(msg("errExcelMissing", { fileName: e.fileName }, `Excel file not found: ${e.fileName}`));
      zipObj[`${folder}/${e.fileName}`] = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (onProgress) onProgress(i + 1, entries.length);
    }
    const zipBytes = fflate.zipSync(zipObj, { level: 6 });
    return { zipName: `${folder}.zip`, bytes: zipBytes };
  }

  global.XlsxExport = { buildExcel, buildZip };
})(window);
