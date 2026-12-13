"use strict";

if (typeof importScripts === "function") {
  importScripts("./carddefs.js");
  importScripts("./i18n.js");
  importScripts("../vendor/opencv.js");
}

function tr(key, params) {
  return self.I18n ? self.I18n.t(key, params) : key;
}

let cvReady = false;
let templatesReady = false;
let initPromise = null;
const templatesByKind = { C20: [], E: [] };

const HI = 140.0;
const LO = 100.0;
const CELL_W = 176;
const CELL_H = 80;
const FW = 12;
const FH = 20;
const FSIZE = FW * FH + 1;
const STAMP_MIN = 650;

function waitForOpenCV() {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (self.cv && (self.cv.calledRun || typeof self.cv.Mat === "function")) {
        cvReady = true;
        resolve(self.cv);
        return true;
      }
      return false;
    };
    if (check()) return;
    if (self.cv) {
      const prev = self.cv.onRuntimeInitialized;
      self.cv.onRuntimeInitialized = () => {
        if (prev) prev();
        cvReady = true;
        resolve(self.cv);
      };
    } else {
      reject(new Error("OpenCV.js が読み込まれていません"));
    }
  });
}

async function loadTemplates() {
  if (templatesReady) return;
  const res = await fetch("../data/templates.bin");
  if (!res.ok) throw new Error("見本データ（templates.bin）を読み込めませんでした");
  const buf = await res.arrayBuffer();
  parseTemplatesBuffer(buf);
}

function parseTemplatesBuffer(buf) {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  if (bytes[0] !== 0x54 || bytes[1] !== 0x43 || bytes[2] !== 0x54 || bytes[3] !== 0x31) {
    throw new Error("見本データの形式が不正です");
  }
  const count = view.getUint32(4, true);
  templatesByKind.C20 = [];
  templatesByKind.E = [];
  let off = 8;
  const inv255 = 1.0 / 255.0;
  for (let i = 0; i < count; i++) {
    const kind = bytes[off] === 0 ? "C20" : "E";
    const label = String.fromCharCode(bytes[off + 1]);
    const f = new Float32Array(FSIZE);
    const base = off + 2;
    for (let k = 0; k < FSIZE; k++) {
      f[k] = bytes[base + k] * inv255;
    }
    templatesByKind[kind].push({ label, f });
    off += 2 + FSIZE;
  }
  templatesReady = true;
}

function ensureInit() {
  if (!initPromise) {
    initPromise = Promise.all([waitForOpenCV(), loadTemplates()]);
  }
  return initPromise;
}

// ------------------------------------------------------------ Vision (OpenCV.js)

function rgbaToBgr(cv, rgbaData, w, h) {
  const rgba = cv.matFromArray(h, w, cv.CV_8UC4, rgbaData);
  const bgr = new cv.Mat();
  cv.cvtColor(rgba, bgr, cv.COLOR_RGBA2BGR);
  rgba.delete();
  return bgr;
}

function rectify(cv, bgrSrc, corners, kindObj) {
  const w = Math.round(kindObj.widthCm * HI);
  const h = Math.round(kindObj.heightCm * HI);
  const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    corners[0].x, corners[0].y,
    corners[1].x, corners[1].y,
    corners[2].x, corners[2].y,
    corners[3].x, corners[3].y,
  ]);
  const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0, 0, w, 0, w, h, 0, h,
  ]);
  const m = cv.getPerspectiveTransform(srcPts, dstPts);
  const out = new cv.Mat();
  try {
    cv.warpPerspective(bgrSrc, out, m, new cv.Size(w, h), cv.INTER_CUBIC);
  } finally {
    srcPts.delete();
    dstPts.delete();
    m.delete();
  }
  return out;
}

function downscale(cv, hi) {
  const s = LO / HI;
  const lo = new cv.Mat();
  cv.resize(hi, lo, new cv.Size(Math.round(hi.cols * s), Math.round(hi.rows * s)), 0, 0, cv.INTER_AREA);
  return lo;
}

function minDiff(cv, lo) {
  const chans = new cv.MatVector();
  cv.split(lo, chans);
  const c0 = chans.get(0);
  const c1 = chans.get(1);
  const c2 = chans.get(2);
  const t = new cv.Mat();
  const minc = new cv.Mat();
  const bg = new cv.Mat();
  const diff = new cv.Mat();
  try {
    cv.min(c0, c1, t);
    cv.min(t, c2, minc);
    cv.medianBlur(minc, bg, 31);
    cv.subtract(bg, minc, diff);
  } finally {
    c0.delete(); c1.delete(); c2.delete();
    chans.delete();
    t.delete(); minc.delete(); bg.delete();
  }
  return diff;
}

function fitComponents(cv, mask, horizontal, minLen) {
  const kSize = horizontal ? new cv.Size(25, 1) : new cv.Size(1, 25);
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, kSize);
  const joined = new cv.Mat();
  const labels = new cv.Mat();
  const stats = new cv.Mat();
  const centroids = new cv.Mat();
  const out = [];
  try {
    cv.morphologyEx(mask, joined, cv.MORPH_CLOSE, kernel);
    const n = cv.connectedComponentsWithStats(joined, labels, stats, centroids);
    const lData = labels.data32S;
    const cols = labels.cols;
    const sData = stats.data32S;
    for (let i = 1; i < n; i++) {
      const sb = i * 5;
      const st0 = sData[sb];
      const st1 = sData[sb + 1];
      const st2 = sData[sb + 2];
      const st3 = sData[sb + 3];
      const len = horizontal ? st2 : st3;
      if (len < minLen) continue;
      const coords = [];
      for (let y = st1; y < st1 + st3; y++) {
        const rowOff = y * cols;
        for (let x = st0; x < st0 + st2; x++) {
          if (lData[rowOff + x] === i) {
            coords.push(x - st0, y - st1);
          }
        }
      }
      if (coords.length >= 4) {
        const pts = cv.matFromArray(coords.length >> 1, 1, cv.CV_32SC2, coords);
        const line = new cv.Mat();
        try {
          cv.fitLine(pts, line, cv.DIST_L2, 0.0, 0.01, 0.01);
          const a = line.data32F;
          out.push([a[0], a[1], a[2] + st0, a[3] + st1, len]);
        } finally {
          pts.delete();
          line.delete();
        }
      }
    }
  } finally {
    kernel.delete();
    joined.delete();
    labels.delete();
    stats.delete();
    centroids.delete();
  }
  return out;
}

function mergeLines(fits, horizontal, cx, cy, tol) {
  function pos(l) {
    return horizontal
      ? l[3] + l[1] * ((cx - l[2]) / l[0])
      : l[2] + l[0] * ((cy - l[3]) / l[1]);
  }
  const sorted = fits
    .filter((l) => (horizontal ? Math.abs(l[0]) > 1e-6 : Math.abs(l[1]) > 1e-6))
    .sort((a, b) => pos(a) - pos(b));

  const groups = [];
  let groupStart = NaN;
  for (const l of sorted) {
    const p = pos(l);
    if (groups.length > 0 && Math.abs(p - groupStart) < tol) {
      groups[groups.length - 1].push(l);
    } else {
      groups.push([l]);
      groupStart = p;
    }
  }
  return groups.map((g) => {
    let best = g[0];
    let lenSum = 0;
    for (const l of g) {
      lenSum += l[4];
      if (l[4] > best[4]) best = l;
    }
    const vx = best[0];
    const vy = best[1];
    let x0, y0;
    if (horizontal) {
      x0 = cx;
      y0 = best[3] + vy * ((cx - best[2]) / vx);
    } else {
      x0 = best[2] + vx * ((cy - best[3]) / vy);
      y0 = cy;
    }
    return { vx, vy, x0, y0, len: lenSum, pos: horizontal ? y0 : x0, slope: vy / vx };
  });
}

function chain(ysIn) {
  const ys = ysIn.slice().sort((a, b) => a - b);
  let best = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const c = [ys[i], ys[i + 1]];
    let j = i + 2;
    while (j < ys.length) {
      const last = c[c.length - 1] - c[c.length - 2];
      const d = ys[j] - c[c.length - 1];
      if (d >= 0.75 * last && d <= 1.3 * last) {
        c.push(ys[j]);
        j++;
      } else if (d >= 1.7 * last && d <= 2.4 * last) {
        c.push((c[c.length - 1] + ys[j]) / 2, ys[j]);
        j++;
      } else {
        j++;
      }
    }
    if (c.length > best.length) best = c;
  }
  return best;
}

function trimChain(c, nominal) {
  if (c.length === 0) return [];
  let lo = 0;
  let hi = c.length - 1;
  const ok = (a, b) => (b - a) >= 0.8 * nominal && (b - a) <= 1.3 * nominal;
  while (lo < hi && !ok(c[lo], c[lo + 1])) lo++;
  while (hi > lo && !ok(c[hi - 1], c[hi])) hi--;
  return c.slice(lo, hi + 1);
}

function vLinesInBand(cv, diff, ytop, ybot, cx) {
  const m = new cv.Mat();
  const band = cv.Mat.zeros(diff.rows, diff.cols, cv.CV_8UC1);
  const mb = new cv.Mat();
  const ver = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, 60));
  let merged = [];
  try {
    cv.threshold(diff, m, 13.0, 255.0, cv.THRESH_BINARY);
    const y0 = Math.max(0, Math.min(m.rows - 1, Math.trunc(ytop)));
    const y1 = Math.max(y0 + 1, Math.min(m.rows, Math.trunc(ybot)));
    const roi = band.roi(new cv.Rect(0, y0, m.cols, y1 - y0));
    roi.setTo(new cv.Scalar(255));
    roi.delete();
    cv.bitwise_and(m, band, mb);
    cv.morphologyEx(mb, ver, cv.MORPH_OPEN, kernel);
    const fits = fitComponents(cv, ver, false, 0.45 * (ybot - ytop));
    merged = mergeLines(fits, false, cx, (ytop + ybot) / 2, 10.0);
  } finally {
    m.delete(); band.delete(); mb.delete(); ver.delete(); kernel.delete();
  }
  return merged
    .map((l) => [
      l.x0 + l.vx * ((ytop - l.y0) / l.vy),
      l.x0 + l.vx * ((ybot - l.y0) / l.vy),
    ])
    .sort((a, b) => a[0] - b[0]);
}

function pickColumns(vs, nominal) {
  if (vs.length < 2) throw new Error(tr("errGridCols"));
  let bestStart = 0;
  let bestLen = 1;
  let i = 0;
  while (i < vs.length) {
    let j = i;
    while (j + 1 < vs.length) {
      const sp = vs[j + 1][0] - vs[j][0];
      if (sp >= 0.85 * nominal && sp <= 1.15 * nominal) j++;
      else break;
    }
    const len = j - i + 1;
    if (len > bestLen) {
      bestLen = len;
      bestStart = i;
    }
    i = j + 1;
  }
  if (bestLen < 2) throw new Error(tr("errGridColPitch"));
  const run = vs.slice(bestStart, bestStart + bestLen);
  while (run.length < 5) {
    const a = run[run.length - 1];
    const b = run[run.length - 2];
    run.push([a[0] + (a[0] - b[0]), a[1] + (a[1] - b[1])]);
  }
  return run.slice(0, 5);
}

function runLength(vs, nominal) {
  let best = vs.length === 0 ? 0 : 1;
  let i = 0;
  while (i < vs.length) {
    let j = i;
    while (j + 1 < vs.length) {
      const sp = vs[j + 1][0] - vs[j][0];
      if (sp >= 0.85 * nominal && sp <= 1.15 * nominal) j++;
      else break;
    }
    best = Math.max(best, j - i + 1);
    i = j + 1;
  }
  return best;
}

function measuredColPitch(vs, nominal) {
  const mid = (v) => (v[0] + v[1]) / 2;
  let bestStart = 0;
  let bestLen = 0;
  let i = 0;
  while (i < vs.length) {
    let j = i;
    while (j + 1 < vs.length) {
      const sp = mid(vs[j + 1]) - mid(vs[j]);
      if (sp >= 0.75 * nominal && sp <= 1.25 * nominal) j++;
      else break;
    }
    if (j - i + 1 > bestLen) {
      bestLen = j - i + 1;
      bestStart = i;
    }
    i = j + 1;
  }
  if (bestLen < 3) return null;
  const spacings = [];
  for (let k = bestStart; k < bestStart + bestLen - 1; k++) {
    spacings.push(mid(vs[k + 1]) - mid(vs[k]));
  }
  spacings.sort((a, b) => a - b);
  return spacings[Math.floor(spacings.length / 2)];
}

function detectGrid(cv, lo, kindObj, rowCount) {
  const nominalRow0 = kindObj.rowPitchCm * LO;
  const nominalCol0 = kindObj.colPitchCm * LO;
  const cx = lo.cols / 2.0;
  const cy = lo.rows / 2.0;
  const diff = minDiff(cv, lo);

  try {
    const bandTop = kindObj.dataTopCm * LO;
    const bandBottom = Math.min(lo.rows - 1.0, bandTop + rowCount * nominalRow0 * 1.1);
    const v0 = bandBottom - bandTop > 100 ? vLinesInBand(cv, diff, bandTop, bandBottom, cx) : [];
    const measured = measuredColPitch(v0, nominalCol0);
    const nominalCol = measured !== null ? measured : nominalCol0;
    const nominalRow = nominalCol * kindObj.rowPitchCm / kindObj.colPitchCm;

    let best = [];
    const thrs = [22, 16, 12, 9, 7];
    const klens = [70, 50];
    outer: for (const thr of thrs) {
      for (const klen of klens) {
        const m = new cv.Mat();
        const hor = new cv.Mat();
        const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(klen, 1));
        let lines = [];
        try {
          cv.threshold(diff, m, thr - 1, 255.0, cv.THRESH_BINARY);
          cv.morphologyEx(m, hor, cv.MORPH_OPEN, kernel);
          lines = mergeLines(fitComponents(cv, hor, true, 200.0), true, cx, cy, 8.0);
        } finally {
          m.delete(); hor.delete(); kernel.delete();
        }
        const chained = trimChain(chain(lines.map((l) => l.pos)), nominalRow);
        const withSlope = chained.map((p) => {
          let near = null;
          let minD = Infinity;
          for (const l of lines) {
            const d = Math.abs(l.pos - p);
            if (d < minD) { minD = d; near = l; }
          }
          return [p, near && minD < 1.5 ? near.slope : NaN];
        });
        if (withSlope.length > best.length) best = withSlope;
        if (withSlope.length >= rowCount + 1) break outer;
      }
    }

    if (best.length < rowCount) {
      throw new Error(tr("errGridRows", { n: best.length }));
    }

    const rows = best.map((r) => [r[0], r[1]]);
    for (let i = 0; i < rows.length; i++) {
      if (Number.isNaN(rows[i][1])) {
        const nb = [];
        if (i - 1 >= 0 && !Number.isNaN(rows[i - 1][1])) nb.push(rows[i - 1][1]);
        if (i + 1 < rows.length && !Number.isNaN(rows[i + 1][1])) nb.push(rows[i + 1][1]);
        rows[i][1] = nb.length === 0 ? 0.0 : nb.reduce((a, b) => a + b, 0) / nb.length;
      }
    }

    let info = `縮尺 欄${Math.round(nominalCol)}px・行${Math.round(nominalRow)}px、行の線 ${rows.length}本`;
    let sel;
    if (rows.length === rowCount) {
      const p0 = rows[0][0];
      const p1 = rows[1][0];
      rows.unshift([p0 - (p1 - p0) * 0.97, rows[0][1]]);
      sel = rows.slice(0, rowCount + 1);
      info += "（1本補った）";
    } else {
      const yExp = kindObj.dataTopCm * LO;
      const starts = [];
      for (let s = 0; s <= rows.length - (rowCount + 1); s++) {
        if (Math.abs(rows[s][0] - yExp) <= 3 * nominalRow) starts.push(s);
      }
      let chosen;
      if (starts.length === 0) {
        chosen = 0;
      } else if (starts.length === 1) {
        chosen = starts[0];
      } else {
        const dmin = Math.min(...starts.map((s) => Math.abs(rows[s][0] - yExp)));
        const near = starts.filter((s) => Math.abs(rows[s][0] - yExp) <= dmin + 0.25 * nominalRow);
        if (near.length === 1) {
          chosen = near[0];
        } else {
          const sup = new Map();
          for (const s of near) {
            const vs = vLinesInBand(cv, diff, rows[s][0], rows[s + rowCount][0], cx);
            sup.set(s, runLength(vs, nominalCol));
          }
          near.sort((a, b) => {
            const ds = (sup.get(b) || 0) - (sup.get(a) || 0);
            if (ds !== 0) return ds;
            return Math.abs(rows[a][0] - yExp) - Math.abs(rows[b][0] - yExp);
          });
          chosen = near[0];
        }
      }
      sel = rows.slice(chosen, chosen + rowCount + 1);
      info += `、候補${starts.length}、先頭${chosen}（y=${Math.round(rows[chosen][0])}、想定${Math.round(yExp)}）`;
    }

    const ytop = sel[0][0];
    const ybot = sel[sel.length - 1][0];
    const verticals = vLinesInBand(cv, diff, ytop, ybot, cx);
    const five = pickColumns(verticals, nominalCol);
    const cols = five.map((v) => {
      const bb = (v[1] - v[0]) / (ybot - ytop);
      return [v[0] - bb * ytop, bb];
    });
    return { rows: sel, cols, cx, info };
  } finally {
    diff.delete();
  }
}

function intersect(row, cx, col) {
  const s = row[1];
  const y = (row[0] + s * (col[0] - cx)) / (1 - s * col[1]);
  const x = col[0] + col[1] * y;
  return [x, y];
}

function lerp2(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function cutCells(cv, hi, grid, rowCount) {
  const s = HI / LO;
  const ix = -0.06;
  const iy = 0.05;
  const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0, 0, CELL_W, 0, CELL_W, CELL_H, 0, CELL_H,
  ]);
  const result = [];
  try {
    for (let i = 0; i < rowCount; i++) {
      const row = [];
      for (let j = 0; j < 4; j++) {
        const tl0 = intersect(grid.rows[i], grid.cx, grid.cols[j]);
        const tr0 = intersect(grid.rows[i], grid.cx, grid.cols[j + 1]);
        const bl0 = intersect(grid.rows[i + 1], grid.cx, grid.cols[j]);
        const br0 = intersect(grid.rows[i + 1], grid.cx, grid.cols[j + 1]);
        const tl = lerp2(lerp2(tl0, tr0, ix), lerp2(bl0, br0, ix), iy);
        const tr = lerp2(lerp2(tr0, tl0, ix), lerp2(br0, bl0, ix), iy);
        const bl = lerp2(lerp2(bl0, br0, ix), lerp2(tl0, tr0, ix), iy);
        const br = lerp2(lerp2(br0, bl0, ix), lerp2(tr0, tl0, ix), iy);
        const src = cv.matFromArray(4, 1, cv.CV_32FC2, [
          tl[0] * s, tl[1] * s,
          tr[0] * s, tr[1] * s,
          br[0] * s, br[1] * s,
          bl[0] * s, bl[1] * s,
        ]);
        const m = cv.getPerspectiveTransform(src, dst);
        const cell = new cv.Mat();
        try {
          cv.warpPerspective(hi, cell, m, new cv.Size(CELL_W, CELL_H), cv.INTER_CUBIC);
        } finally {
          src.delete();
          m.delete();
        }
        row.push(cell);
      }
      result.push(row);
    }
  } finally {
    dst.delete();
  }
  return result;
}

// ------------------------------------------------------------ Auto Corner Detection

function orderQuad(pts) {
  const sortedByY = pts.slice().sort((a, b) => a.y - b.y);
  const top = sortedByY.slice(0, 2).sort((a, b) => a.x - b.x);
  const bottom = sortedByY.slice(2, 4).sort((a, b) => a.x - b.x);
  return [top[0], top[1], bottom[1], bottom[0]];
}

function quadArea(q) {
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) * 0.5;
}

function isValidCardQuad(q, w, h) {
  const margin = 2.0;
  let onBorderCount = 0;
  for (const p of q) {
    if (p.x <= margin || p.y <= margin || p.x >= w - margin || p.y >= h - margin) onBorderCount++;
  }
  if (onBorderCount >= 3) return false;
  for (let i = 0; i < 4; i++) {
    const prev = q[(i + 3) % 4];
    const curr = q[i];
    const next = q[(i + 1) % 4];
    const ux = prev.x - curr.x;
    const uy = prev.y - curr.y;
    const vx = next.x - curr.x;
    const vy = next.y - curr.y;
    const cross = ux * vy - uy * vx;
    if (cross >= 0.0) return false;
    const lenU = Math.hypot(ux, uy);
    const lenV = Math.hypot(vx, vy);
    if (lenU < 10.0 || lenV < 10.0) return false;
    const cos = (ux * vx + uy * vy) / (lenU * lenV);
    if (Math.abs(cos) > 0.42) return false;
  }
  return true;
}

function detectCorners(cv, rgbaData, origW, origH, guide, kindObj) {
  if (origW < 100 || origH < 100) return null;
  const maxDim = 960.0;
  const scale = Math.min(1.0, maxDim / Math.max(origW, origH));
  const sw = Math.max(1, Math.round(origW * scale));
  const sh = Math.max(1, Math.round(origH * scale));

  const rgba = cv.matFromArray(origH, origW, cv.CV_8UC4, rgbaData);
  const small = new cv.Mat();
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));

  const candidates = [];
  const imgArea = sw * sh;

  function collectFromMask(mask) {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    try {
      cv.findContours(mask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        const area = cv.contourArea(c);
        if (area < imgArea * 0.12 || area > imgArea * 0.96) {
          c.delete();
          continue;
        }
        const hull = new cv.Mat();
        const hull2f = new cv.Mat();
        try {
          cv.convexHull(c, hull, false, true);
          hull.convertTo(hull2f, cv.CV_32FC2);
          const peri = cv.arcLength(hull2f, true);
          for (const eps of [0.015, 0.025, 0.04, 0.06]) {
            const approx = new cv.Mat();
            cv.approxPolyDP(hull2f, approx, eps * peri, true);
            const rows = approx.rows;
            if (rows === 4) {
              const d = approx.data32F;
              candidates.push(orderQuad([
                { x: d[0], y: d[1] },
                { x: d[2], y: d[3] },
                { x: d[4], y: d[5] },
                { x: d[6], y: d[7] },
              ]));
              approx.delete();
              break;
            }
            approx.delete();
          }
          const rect = cv.minAreaRect(hull2f);
          const rectArea = rect.size.width * rect.size.height;
          if (rectArea > 0 && area / rectArea >= 0.84) {
            const boxPts = cv.RotatedRect.points(rect);
            candidates.push(orderQuad(boxPts));
          }
        } finally {
          c.delete();
          hull.delete();
          hull2f.delete();
        }
      }
    } finally {
      contours.delete();
      hierarchy.delete();
    }
  }

  try {
    cv.resize(rgba, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);

    // 1) Otsu
    const otsu = new cv.Mat();
    const otsuClosed = new cv.Mat();
    cv.threshold(blur, otsu, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    cv.morphologyEx(otsu, otsuClosed, cv.MORPH_CLOSE, kernel);
    otsu.delete();
    collectFromMask(otsuClosed);
    otsuClosed.delete();

    // 2) Center mean threshold
    const cx0 = Math.max(0, Math.min(sw - 1, Math.trunc(sw * 0.3)));
    const cy0 = Math.max(0, Math.min(sh - 1, Math.trunc(sh * 0.25)));
    const cx1 = Math.max(cx0 + 1, Math.min(sw, Math.trunc(sw * 0.7)));
    const cy1 = Math.max(cy0 + 1, Math.min(sh, Math.trunc(sh * 0.75)));
    const centerSub = blur.roi(new cv.Rect(cx0, cy0, cx1 - cx0, cy1 - cy0));
    const meanVal = cv.mean(centerSub)[0];
    centerSub.delete();
    for (const delta of [-25, -40]) {
      const thr = Math.max(60, Math.min(230, meanVal + delta));
      const m = new cv.Mat();
      const mc = new cv.Mat();
      cv.threshold(blur, m, thr, 255, cv.THRESH_BINARY);
      cv.morphologyEx(m, mc, cv.MORPH_CLOSE, kernel);
      m.delete();
      collectFromMask(mc);
      mc.delete();
    }

    // 3) Canny
    for (const [t1, t2] of [[40, 120], [60, 180]]) {
      const edges = new cv.Mat();
      const dilated = new cv.Mat();
      cv.Canny(blur, edges, t1, t2);
      cv.dilate(edges, dilated, kernel);
      edges.delete();
      collectFromMask(dilated);
      dilated.delete();
    }
  } finally {
    rgba.delete();
    small.delete();
    gray.delete();
    blur.delete();
    kernel.delete();
  }

  const g = guide || { left: 0.1, top: 0.05, right: 0.9, bottom: 0.95 };
  const expectedCorners = [
    { x: g.left * sw, y: g.top * sh },
    { x: g.right * sw, y: g.top * sh },
    { x: g.right * sw, y: g.bottom * sh },
    { x: g.left * sw, y: g.bottom * sh },
  ];
  const diag = Math.hypot(sw, sh);
  const targetAspect = kindObj.widthCm / kindObj.heightCm;
  const guideArea = quadArea(expectedCorners);

  let bestQuad = null;
  let bestScore = -1.0;

  for (const q of candidates) {
    if (!isValidCardQuad(q, sw, sh)) continue;
    const topW = Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y);
    const botW = Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y);
    const leftH = Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y);
    const rightH = Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y);
    const avgW = (topW + botW) * 0.5;
    const avgH = (leftH + rightH) * 0.5;
    if (avgH < sh * 0.40 || avgW < sw * 0.22) continue;

    const aspect = avgW / avgH;
    const aspectErr = Math.abs(aspect - targetAspect) / targetAspect;
    if (aspectErr > 0.18) continue;

    const wSym = Math.min(topW, botW) / Math.max(topW, botW);
    const hSym = Math.min(leftH, rightH) / Math.max(leftH, rightH);
    if (wSym < 0.80 || hSym < 0.80) continue;

    const candArea = quadArea(q);
    if (guide && guideArea > 0) {
      const relArea = candArea / guideArea;
      if (relArea < 0.72 || relArea > 1.35) continue;
    }

    let sumDist = 0;
    for (let i = 0; i < 4; i++) {
      sumDist += Math.hypot(q[i].x - expectedCorners[i].x, q[i].y - expectedCorners[i].y);
    }
    const avgCornerDist = sumDist / 4.0;
    if (guide && avgCornerDist > diag * 0.12) continue;

    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const aspectScore = clamp01(1.0 - aspectErr / 0.25);
    const symScore = (wSym + hSym) * 0.5;
    const guideScore = clamp01(1.0 - avgCornerDist / (diag * 0.25));
    const areaScore = guide && guideArea > 0
      ? clamp01(1.0 - Math.abs(candArea / guideArea - 1.0) / 0.35)
      : Math.min(1.0, (candArea / imgArea) / 0.55);

    const score = aspectScore * 0.30 + symScore * 0.20 + guideScore * 0.30 + areaScore * 0.20;
    if (score > bestScore) {
      bestScore = score;
      bestQuad = q;
    }
  }

  if (!bestQuad) return null;
  return bestQuad.map((p) => ({
    x: Math.max(0, Math.min(origW, p.x / scale)),
    y: Math.max(0, Math.min(origH, p.y / scale)),
  }));
}

// ------------------------------------------------------------ InkMaker & Stamp & Recognizer

function dilate5(px, w, h) {
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(w - 1, x + 2);
      for (let xx = x0; xx <= x1; xx++) {
        if (px[rowOff + xx] !== 0) { v = 1; break; }
      }
      tmp[rowOff + x] = v;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 2);
    const y1 = Math.min(h - 1, y + 2);
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let yy = y0; yy <= y1; yy++) {
        if (tmp[yy * w + x] !== 0) { v = 1; break; }
      }
      out[rowOff + x] = v;
    }
  }
  return out;
}

function makeInkCell(cv, cellMat) {
  const w = cellMat.cols;
  const h = cellMat.rows;
  const gray = new cv.Mat();
  const hsv = new cv.Mat();
  const chans = new cv.MatVector();
  const dil = new cv.Mat();
  const bg = new cv.Mat();
  const diff = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(21, 21));
  let diffBytes, satBytes;
  try {
    cv.cvtColor(cellMat, gray, cv.COLOR_BGR2GRAY);
    cv.cvtColor(cellMat, hsv, cv.COLOR_BGR2HSV);
    cv.split(hsv, chans);
    cv.dilate(gray, dil, kernel);
    cv.GaussianBlur(dil, bg, new cv.Size(0, 0), 6.0);
    cv.subtract(bg, gray, diff);
    diffBytes = new Uint8Array(diff.data);
    const satMat = chans.get(1);
    satBytes = new Uint8Array(satMat.data);
    satMat.delete();
  } finally {
    const c0 = chans.get(0);
    const c2 = chans.get(2);
    c0.delete(); c2.delete();
    chans.delete();
    gray.delete(); hsv.delete(); dil.delete(); bg.delete(); diff.delete(); kernel.delete();
  }

  const hist = new Int32Array(256);
  let total = 0;
  let stampCount = 0;
  const xEnd = Math.max(11, w - 10);
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 10; x < xEnd; x++) {
      const d = diffBytes[base + x];
      hist[d]++;
      total++;
      if (d > 20) stampCount++;
    }
  }
  let cum = 0;
  let p995 = 0;
  const target = total * 0.995;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (cum >= target) { p995 = v; break; }
  }
  const threshold = Math.min(40.0, Math.max(18.0, 0.4 * p995));

  const px = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    px[i] = diffBytes[i] > threshold && satBytes[i] < 70 ? 1 : 0;
  }
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 0; x < 3; x++) {
      px[base + x] = 0;
      px[base + (w - 1 - x)] = 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = 0; y < h; y++) s += px[y * w + x];
    if (s > 0.75 * h) for (let y = 0; y < h; y++) px[y * w + x] = 0;
  }
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let s = 0;
    for (let x = 0; x < w; x++) s += px[base + x];
    if (s > 0.85 * w) for (let x = 0; x < w; x++) px[base + x] = 0;
  }
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 168; x < w; x++) px[base + x] = 0;
    for (let x = 0; x < Math.min(6, w); x++) px[base + x] = 0;
  }
  const colNow = new Int32Array(w);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = 0; y < h; y++) s += px[y * w + x];
    colNow[x] = s;
  }
  for (const [za, zb] of [[w - 20, w - 6], [4, 18]]) {
    for (let x = za; x < zb; x++) {
      if (x >= 0 && x < w && colNow[x] >= 0.55 * h) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          for (let y = 0; y < h; y++) px[y * w + xx] = 0;
        }
      }
    }
  }

  const colSum = new Int32Array(w);
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 0; x < w; x++) if (px[base + x] !== 0) colSum[x]++;
  }
  const smooth = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    let a = 0;
    for (let k = -1; k <= 1; k++) {
      const xx = x + k;
      if (xx >= 0 && xx < w) a += colSum[xx];
    }
    smooth[x] = a / 3.0;
  }
  const pxd = dilate5(px, w, h);
  return { w, h, px, pxd, colSum, smooth, stamp: stampCount };
}

function rightEdge(c) {
  let start = -1;
  let last = -1;
  let runInk = 0;
  let result = null;
  function close() {
    if (start < 0) return;
    const width = last - start + 1;
    const mean = runInk / width;
    const isLine = width <= 7 && mean >= 0.4 * c.h;
    const atEdge = start >= c.w - 12;
    if (runInk >= 60 && !isLine && !atEdge) result = last + 1;
  }
  for (let x = 0; x < c.w; x++) {
    if (c.colSum[x] > 0) {
      if (start < 0) { start = x; runInk = 0; }
      last = x;
      runInk += c.colSum[x];
    } else if (start >= 0 && x - last > 6) {
      close();
      start = -1;
    }
  }
  close();
  return result;
}

function valley(col, rb, d, cVal, shift) {
  let s = 0;
  const xs = [rb - d, rb - 2 * d, rb - 2 * d - cVal, rb - 3 * d - cVal];
  for (let i = 0; i < 4; i++) {
    const x = Math.round(xs[i] + shift);
    if (x < 1 || x >= col.length - 1) {
      s += 1e3;
      continue;
    }
    s += Math.min(col[x - 1], col[x], col[x + 1]);
  }
  return s;
}

function fitPitch(cells) {
  let best = Infinity;
  let bd = 22.0;
  let bc = 10.0;
  for (let d = 15.0; d <= 30.5; d += 0.5) {
    for (let cVal = 6.0; cVal <= 19.5; cVal += 0.5) {
      let total = 0;
      for (let i = 0; i < cells.length; i++) {
        const ink = cells[i][0];
        const rb = cells[i][1];
        let m = Infinity;
        for (let sh = -2; sh <= 2; sh++) {
          const v = valley(ink.smooth, rb, d, cVal, sh);
          if (v < m) m = v;
        }
        total += m;
      }
      if (total < best) {
        best = total;
        bd = d;
        bc = cVal;
      }
    }
  }
  return { d: bd, c: bc };
}

function cellShift(ink, rb, p) {
  let bestSh = 0;
  let bestV = Infinity;
  for (let sh = -3; sh <= 3; sh++) {
    const v = valley(ink.smooth, rb, p.d, p.c, sh);
    if (v < bestV) { bestV = v; bestSh = sh; }
  }
  return bestSh;
}

function slotsOf(rb, p, shift) {
  const b = [
    rb,
    rb - p.d,
    rb - 2 * p.d,
    rb - 2 * p.d - p.c,
    rb - 3 * p.d - p.c,
    rb - 4 * p.d - p.c,
  ];
  const r = (v) => Math.round(v + shift);
  return [
    [r(b[5]), r(b[4])],
    [r(b[4]), r(b[3])],
    [r(b[3]), r(b[2])],
    [r(b[2]), r(b[1])],
    [r(b[1]), r(b[0])],
  ];
}

function featureOf(c, x1i, x2i) {
  const out = new Float32Array(FSIZE);
  const x1 = Math.max(0, x1i);
  const x2 = Math.min(c.w, x2i);
  if (x2 - x1 < 3) return out;
  let ink = 0;
  let ymin = c.h;
  let ymax = -1;
  for (let y = 0; y < c.h; y++) {
    const base = y * c.w;
    for (let x = x1; x < x2; x++) {
      if (c.pxd[base + x] !== 0) {
        ink++;
        if (y < ymin) ymin = y;
        if (y > ymax) ymax = y;
      }
    }
  }
  if (ink < 12 || ymax < 0) return out;
  const sh = ymax - ymin + 1;
  const sw = x2 - x1;
  for (let oy = 0; oy < FH; oy++) {
    const ya = ymin + (oy * sh) / FH;
    const yb = ymin + ((oy + 1) * sh) / FH;
    const ys0 = Math.floor(ya);
    const ys1 = Math.min(c.h, Math.max(ys0 + 1, Math.ceil(yb)));
    for (let ox = 0; ox < FW; ox++) {
      const xa = x1 + (ox * sw) / FW;
      const xb = x1 + ((ox + 1) * sw) / FW;
      const xs0 = Math.floor(xa);
      const xs1 = Math.min(x2, Math.max(xs0 + 1, Math.ceil(xb)));
      let s = 0;
      let n = 0;
      for (let yy = ys0; yy < ys1; yy++) {
        const base = yy * c.w;
        for (let xx = xs0; xx < xs1; xx++) {
          s += c.pxd[base + xx];
          n++;
        }
      }
      out[oy * FW + ox] = n > 0 ? s / n : 0;
    }
  }
  out[FW * FH] = 1.0;
  return out;
}

function classify(kindId, f) {
  if (f[FSIZE - 1] === 0) return [" ", 1.0];
  const list = templatesByKind[kindId];
  if (!list || list.length === 0) return [" ", 0.0];

  let d0 = Infinity, l0 = " ";
  let d1 = Infinity, l1 = " ";
  let d2 = Infinity, l2 = " ";

  for (let tIdx = 0; tIdx < list.length; tIdx++) {
    const t = list[tIdx];
    const tf = t.f;
    let d = 0;
    for (let i = 0; i < FSIZE; i++) {
      const e = f[i] - tf[i];
      d += e * e;
    }
    if (d < d2) {
      if (d < d1) {
        if (d < d0) {
          d2 = d1; l2 = l1;
          d1 = d0; l1 = l0;
          d0 = d; l0 = t.label;
        } else {
          d2 = d1; l2 = l1;
          d1 = d; l1 = t.label;
        }
      } else {
        d2 = d; l2 = t.label;
      }
    }
  }

  const votes = {};
  let total = 0;
  const top = [[d0, l0], [d1, l1], [d2, l2]];
  for (const [d, lab] of top) {
    if (!Number.isFinite(d)) continue;
    const w = 1.0 / (Math.sqrt(d) + 1e-6);
    votes[lab] = (votes[lab] || 0) + w;
    total += w;
  }
  let bestLab = " ";
  let bestVal = -1;
  for (const lab of Object.keys(votes)) {
    if (votes[lab] > bestVal) {
      bestVal = votes[lab];
      bestLab = lab;
    }
  }
  return [bestLab, total > 0 ? bestVal / total : 0.0];
}

function markOrderProblems(rows) {
  const parseHm = self.CardDefs.parseHm;
  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r];
    const times = cells.map((c) => parseHm(c.text));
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
    if (bad.some(Boolean)) {
      for (let j = 0; j < 4; j++) {
        if (bad[j]) {
          cells[j] = Object.assign({}, cells[j], { flagged: true, note: "order" });
        }
      }
    }
  }
}

function readInks(kindId, inks) {
  const rights = new Map();
  const fitCells = [];
  for (const row of inks) {
    for (let j = 0; j < row.length; j++) {
      const ink = row[j];
      if (ink.stamp < STAMP_MIN) continue;
      const rb = rightEdge(ink);
      if (rb === null) continue;
      rights.set(ink, rb);
      if (kindId === "C20" || j < 2) fitCells.push([ink, rb]);
    }
  }
  const pitch = fitCells.length >= 5
    ? fitPitch(fitCells)
    : kindId === "C20"
      ? { d: 23.5, c: 9.0 }
      : { d: 18.5, c: 13.5 };

  const idx = [0, 1, 3, 4];
  const result = [];
  const digit = (ch) => (ch >= "0" && ch <= "9" ? ch.charCodeAt(0) - 48 : -1);

  for (const row of inks) {
    const cells = [];
    for (let j = 0; j < row.length; j++) {
      const ink = row[j];
      const rb = rights.get(ink);
      if (rb === undefined) {
        cells.push({ text: "", flagged: false, note: "", conf: 1.0 });
        continue;
      }
      const shift = cellShift(ink, rb, pitch);
      const sl = slotsOf(rb, pitch, shift);
      const mid = idx.map((k) => featureOf(ink, sl[k][0], sl[k][1]));
      const h1 = classify(kindId, mid[0]);
      const h2 = classify(kindId, mid[1]);
      const m1 = classify(kindId, mid[2]);
      const m2 = classify(kindId, mid[3]);
      const conf = Math.min(h1[0] === " " ? 1.0 : h1[1], h2[1], m1[1], m2[1]);
      const tens = h1[0] === " " ? 0 : digit(h1[0]);
      const hour = tens >= 0 && digit(h2[0]) >= 0 ? tens * 10 + digit(h2[0]) : -1;
      const minute = digit(m1[0]) >= 0 && digit(m2[0]) >= 0 ? digit(m1[0]) * 10 + digit(m2[0]) : -1;
      const handwritingRisk = kindId === "E" && j >= 2 && conf < 0.9;

      if (handwritingRisk) {
        cells.push({ text: "", flagged: false, note: "handwriting", conf });
      } else if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        cells.push({ text: "", flagged: true, note: "unreadable", conf });
      } else {
        const text = `${hour}:${String(minute).padStart(2, "0")}`;
        cells.push({ text, flagged: conf < 0.75, note: "check", conf });
      }
    }
    result.push(cells);
  }
  markOrderProblems(result);
  return result;
}

function mergeShots(shots) {
  if (shots.length === 1) return shots[0];
  const out = [];
  for (let r = 0; r < shots[0].length; r++) {
    const cells = [];
    for (let c = 0; c < 4; c++) {
      const cands = shots.map((s) => s[r][c]);
      const groupsMap = new Map();
      for (const cand of cands) {
        if (!groupsMap.has(cand.text)) groupsMap.set(cand.text, []);
        groupsMap.get(cand.text).push(cand);
      }
      const groups = Array.from(groupsMap.values());
      groups.sort((a, b) => {
        if (b.length !== a.length) return b.length - a.length;
        const maxA = Math.max(...a.map((x) => x.conf));
        const maxB = Math.max(...b.map((x) => x.conf));
        return maxB - maxA;
      });
      const best = groups[0];
      let chosen = best[0];
      for (const x of best) if (x.conf > chosen.conf) chosen = x;
      const allAgree = best.length === shots.length;
      const anyText = cands.some((x) => x.text.length > 0);
      let flagged;
      if (allAgree && chosen.text.length > 0) flagged = false;
      else if (allAgree) flagged = cands.some((x) => x.flagged);
      else if (!anyText) flagged = false;
      else flagged = true;
      const note = !allAgree && anyText ? "unstable" : chosen.note;
      cells.push(Object.assign({}, chosen, { flagged, note }));
    }
    out.push(cells);
  }
  return out;
}

function scaleCorners(corners, s) {
  let cx = 0, cy = 0;
  for (const p of corners) { cx += p.x; cy += p.y; }
  cx /= corners.length;
  cy /= corners.length;
  return corners.map((p) => ({ x: cx + (p.x - cx) * s, y: cy + (p.y - cy) * s }));
}

function cellMatToRgba(cv, mat) {
  const rgba = new cv.Mat();
  cv.cvtColor(mat, rgba, cv.COLOR_BGR2RGBA);
  const copy = new Uint8Array(rgba.data);
  rgba.delete();
  return copy;
}

function readOneShot(cv, bgrSrc, corners, face, captureImages) {
  const kindObj = self.CardDefs.CARD_KINDS[face.kind];
  const rowCount = face.rowDays.length;
  const hi = rectify(cv, bgrSrc, corners, kindObj);
  const lo = downscale(cv, hi);
  let grid;
  try {
    grid = detectGrid(cv, lo, kindObj, rowCount);
  } finally {
    lo.delete();
  }
  const cells = cutCells(cv, hi, grid, rowCount);
  hi.delete();
  const inks = [];
  const images = captureImages ? [] : null;
  for (let r = 0; r < cells.length; r++) {
    const inkRow = [];
    const imgRow = captureImages ? [] : null;
    for (let c = 0; c < cells[r].length; c++) {
      const m = cells[r][c];
      inkRow.push(makeInkCell(cv, m));
      if (captureImages) imgRow.push(cellMatToRgba(cv, m));
      m.delete();
    }
    inks.push(inkRow);
    if (captureImages) images.push(imgRow);
  }
  const read = readInks(face.kind, inks);
  return { read, images, info: grid.info };
}

function runPipeline(cv, rgbaData, width, height, corners, face, onProgress) {
  const bgrSrc = rgbaToBgr(cv, rgbaData, width, height);
  const shots = [];
  let savedImages = null;
  let lastError = null;
  let debug = "";
  const scales = [1.0, 1.006, 0.994];
  try {
    for (let i = 0; i < scales.length; i++) {
      if (onProgress) onProgress(tr("processingStep", { i: i + 1, n: scales.length }));
      const cs = scaleCorners(corners, scales[i]);
      try {
        const res = readOneShot(cv, bgrSrc, cs, face, savedImages === null);
        shots.push(res.read);
        if (savedImages === null) savedImages = res.images;
        if (!debug) debug = res.info;
      } catch (err) {
        lastError = err && err.message ? err.message : String(err);
      }
    }
  } finally {
    bgrSrc.delete();
  }

  if (shots.length === 0) {
    throw new Error(lastError || tr("errReadBody"));
  }
  const merged = mergeShots(shots);
  markOrderProblems(merged);
  const rows = face.rowDays.map((day, r) => ({
    day,
    cells: merged[r].map((cell, c) => ({
      text: cell.text,
      auto: cell.text,
      flagged: cell.flagged,
      note: cell.note,
      edited: false,
      imgRgba: savedImages ? savedImages[r][c] : null,
      imgW: CELL_W,
      imgH: CELL_H,
    })),
  }));
  return { face, rows, debug };
}

// ------------------------------------------------------------ Worker Message Handler

if (typeof self !== "undefined" && typeof self.onmessage !== "undefined") {
  self.onmessage = async (ev) => {
    const msg = ev.data;
    const { id, type } = msg;
    if (msg.lang && self.I18n) self.I18n.setLang(msg.lang);
    try {
      if (type === "init") {
        await ensureInit();
        self.postMessage({ id, ok: true });
      } else if (type === "detectCorners") {
        await ensureInit();
        const kindObj = self.CardDefs.CARD_KINDS[msg.kind];
        const corners = detectCorners(self.cv, msg.rgba, msg.width, msg.height, msg.guide || null, kindObj);
        self.postMessage({ id, ok: true, corners });
      } else if (type === "process") {
        await ensureInit();
        const reading = runPipeline(
          self.cv,
          msg.rgba,
          msg.width,
          msg.height,
          msg.corners,
          msg.face,
          (status) => self.postMessage({ id, progress: status })
        );
        self.postMessage({ id, ok: true, reading });
      }
    } catch (err) {
      self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
    }
  };
}

// Export for Node verification tests
if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseTemplatesBuffer, detectCorners, runPipeline };
}
