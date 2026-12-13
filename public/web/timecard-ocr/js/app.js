(function () {
  "use strict";

  const CD = window.CardDefs;
  const I18n = window.I18n;
  const Store = window.AppStorage;
  const Xlsx = window.XlsxExport;
  const t = (key, params) => I18n.t(key, params);

  const CARD_REQUEST_FORM_URL = "https://forms.gle/tGUaV6WVTYTTBAo88";
  const PRIVACY_POLICY_URL = "https://tenoadigital-ui.github.io/timecard-privacy/";

  // ------------------------------------------------------------ OCR Worker Client

  class OcrClient {
    constructor() {
      this.worker = null;
      this.nextId = 1;
      this.pending = new Map();
      this.ready = false;
      this.error = null;
      this._initPromise = null;
    }

    start() {
      if (this._initPromise) return this._initPromise;
      this.worker = new Worker("./js/ocr-worker.js");
      this.worker.onmessage = (ev) => {
        const msg = ev.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        if (msg.progress) {
          if (entry.onProgress) entry.onProgress(msg.progress);
          return;
        }
        this.pending.delete(msg.id);
        if (msg.ok) entry.resolve(msg);
        else entry.reject(new Error(msg.error || t("errReadBody")));
      };
      this.worker.onerror = (err) => {
        const e = new Error(err && err.message ? err.message : t("errReadBody"));
        this.error = e.message;
        for (const entry of this.pending.values()) entry.reject(e);
        this.pending.clear();
      };
      this._initPromise = this._call({ type: "init", lang: I18n.getLang() })
        .then(() => {
          this.ready = true;
          this.error = null;
          updateEngineBadge();
        })
        .catch((err) => {
          this.error = err.message;
          updateEngineBadge();
          throw err;
        });
      return this._initPromise;
    }

    _call(payload, onProgress) {
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject, onProgress });
        this.worker.postMessage(Object.assign({ id, lang: I18n.getLang() }, payload));
      });
    }

    async detectCorners(rgba, width, height, kind) {
      await this.start();
      const res = await this._call({ type: "detectCorners", rgba, width, height, kind });
      return res.corners || null;
    }

    async processFace(rgba, width, height, corners, face, onProgress) {
      await this.start();
      const res = await this._call({ type: "process", rgba, width, height, corners, face }, onProgress);
      return res.reading;
    }
  }

  const ocr = new OcrClient();

  // ------------------------------------------------------------ App State

  const now = new Date();
  const savedPeriod = Store.getPeriod();

  const state = {
    screen: "start",
    kind: "C20",
    kindChosen: false,
    name: Store.getName(),
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    startDay: savedPeriod.startDay,
    endDay: savedPeriod.endDay,
    monthTouched: false,
    faces: {},
    session: [],
    removedSession: [],
    recentNames: Store.loadRecentNames(),

    pendingFace: 0,
    cropData: null,
    processStatus: "",
    reviewFace: 0,
    reviewBackStep: 4,
    excelDone: null,
    doneZip: null,
    lastZip: null,
    zipBusy: false,
    zipProgress: "",
    zipError: null,
    summaryBusy: false,
  };

  let activeScreenCleanup = null;

  function backOfScreen(scr) {
    switch (scr) {
      case "step1": return "start";
      case "step2": return isSessionLocked() ? "start" : "step1";
      case "step3": return "step2";
      case "step4": return "step3";
      case "step5": return "step4";
      case "crop":
      case "process": return "step4";
      case "review": return state.reviewBackStep === 5 ? "step5" : "step4";
      case "excelDone": return "step5";
      case "zip":
      case "done": return "start";
      default: return "start";
    }
  }

  function go(screenName, { replace = false } = {}) {
    state.screen = screenName;
    try {
      if (replace) {
        history.replaceState({ tcScreen: screenName }, "");
      } else if (!history.state || history.state.tcScreen !== screenName) {
        history.pushState({ tcScreen: screenName }, "");
      }
    } catch {
      // ignore if history API restricted
    }
    render();
  }

  function isSessionLocked() {
    return state.session.length > 0;
  }

  function upsertSession(entry) {
    state.removedSession = state.removedSession.filter((e) => e.fileName !== entry.fileName);
    const idx = state.session.findIndex((e) => e.fileName === entry.fileName);
    if (idx >= 0) state.session[idx] = entry;
    else state.session.push(entry);
  }

  function resetAll() {
    state.session = [];
    state.removedSession = [];
    state.faces = {};
    state.name = "";
    state.kindChosen = false;
    state.monthTouched = false;
    const d = new Date();
    state.year = d.getFullYear();
    state.month = d.getMonth() + 1;
  }

  function nextEmployee() {
    state.faces = {};
    state.name = "";
    state.kindChosen = false;
    Store.saveName("");
  }

  function updateEngineBadge() {
    const el = document.getElementById("engine-status-text");
    if (!el) return;
    if (ocr.ready) el.textContent = t("engineReady");
    else if (ocr.error) el.textContent = t("engineError", { msg: ocr.error });
    else el.textContent = t("engineLoading");
  }

  // ------------------------------------------------------------ Image Loading & Conversion

  async function decodeImageFile(file, maxDim = 2800) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const imageEl = new Image();
        imageEl.onload = () => resolve(imageEl);
        imageEl.onerror = () => reject(new Error(t("errLoadImageTitle")));
        imageEl.src = url;
      });
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
      return {
        width: w,
        height: h,
        rgba: new Uint8Array(imageData.data.buffer),
        dataUrl,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function rgbaToDataUrl(rgba, w, h) {
    if (!rgba) return null;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    const imgData = new ImageData(new Uint8ClampedArray(rgba), w, h);
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL("image/png");
  }

  // ------------------------------------------------------------ Modals

  const modalRoot = document.getElementById("modal-root");

  function closeModal() {
    modalRoot.innerHTML = "";
  }

  function showDialog({ title, bodyEl, bodyText, buttons }) {
    closeModal();
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    const card = document.createElement("div");
    card.className = "modal-card";

    const header = document.createElement("div");
    header.className = "modal-header";
    header.textContent = title;
    card.appendChild(header);

    const body = document.createElement("div");
    body.className = "modal-body";
    if (bodyEl) body.appendChild(bodyEl);
    else if (bodyText) {
      for (const line of String(bodyText).split("\n")) {
        const p = document.createElement("p");
        p.style.margin = "4px 0";
        p.textContent = line;
        body.appendChild(p);
      }
    }
    card.appendChild(body);

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-text" + (b.danger ? " btn-text-danger" : "");
      btn.textContent = b.label;
      btn.addEventListener("click", () => {
        if (b.keepOpen) {
          b.onClick && b.onClick();
        } else {
          closeModal();
          b.onClick && b.onClick();
        }
      });
      actions.appendChild(btn);
    }
    card.appendChild(actions);
    backdrop.appendChild(card);
    modalRoot.appendChild(backdrop);
  }

  function showError(title, message) {
    showDialog({ title, bodyText: message, buttons: [{ label: t("btnClose") }] });
  }

  function showHelp(currentStep) {
    const steps = I18n.t("helpSteps");
    const wrap = document.createElement("div");
    const ordered = currentStep >= 1 && currentStep <= 5
      ? [steps[currentStep - 1]].concat(steps.filter((_, i) => i !== currentStep - 1))
      : steps;
    ordered.forEach(([titleStr, desc], i) => {
      const div = document.createElement("div");
      div.className = "help-item";
      const h4 = document.createElement("h4");
      h4.textContent = titleStr + (i === 0 && currentStep >= 1 && currentStep <= 5 ? t("currentStepSuffix") : "");
      const p = document.createElement("p");
      p.textContent = desc;
      div.appendChild(h4);
      div.appendChild(p);
      wrap.appendChild(div);
    });
    showDialog({ title: t("helpTitle"), bodyEl: wrap, buttons: [{ label: t("btnClose") }] });
  }

  function showIosInstallGuide() {
    const wrap = document.createElement("div");
    wrap.innerHTML = `
      <p style="margin-top:0">${t("iosGuideIntro")}</p>
      <ol style="padding-left:22px; line-height:1.7">
        <li>${t("iosGuideStep1")}</li>
        <li>${t("iosGuideStep2")}</li>
        <li>${t("iosGuideStep3")}</li>
      </ol>
    `;
    showDialog({ title: t("iosGuideTitle"), bodyEl: wrap, buttons: [{ label: t("btnClose") }] });
  }

  function showEditCellModal(row, cell) {
    const wrap = document.createElement("div");
    if (cell.imgUrl) {
      const img = document.createElement("img");
      img.src = cell.imgUrl;
      img.alt = "cropped cell";
      img.className = "cell-preview-img";
      wrap.appendChild(img);
    }
    if (cell.note && cell.flagged) {
      const p = document.createElement("p");
      p.className = "warn-text";
      p.style.margin = "0 0 6px";
      p.textContent = I18n.translateNote(cell.note);
      wrap.appendChild(p);
    }
    if (cell.auto && cell.auto !== cell.text) {
      const p = document.createElement("p");
      p.style.margin = "0 0 6px";
      p.textContent = t("autoReadLabel", { val: cell.auto });
      wrap.appendChild(p);
    }
    const hint = document.createElement("p");
    hint.className = "muted-text";
    hint.style.margin = "0 0 10px";
    hint.textContent = t("editModalHint");
    wrap.appendChild(hint);

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "text";
    input.className = "text-input";
    input.placeholder = t("editPlaceholder");
    input.value = cell.text || "";
    wrap.appendChild(input);

    const errP = document.createElement("p");
    errP.className = "err-text";
    errP.style.margin = "6px 0 0";
    errP.style.display = "none";
    wrap.appendChild(errP);

    input.addEventListener("input", () => {
      input.classList.remove("is-error");
      errP.style.display = "none";
    });

    showDialog({
      title: t("editModalTitle"),
      bodyEl: wrap,
      buttons: [
        { label: t("btnCancelShort") },
        {
          label: t("btnOk"),
          keepOpen: true,
          onClick: () => {
            const normalized = CD.normalizeHmInput(input.value);
            const mins = normalized === "" ? null : CD.parseHm(normalized);
            if (normalized === "" || mins !== null) {
              cell.text = mins !== null ? CD.formatHm(mins) : "";
              cell.edited = true;
              cell.flagged = false;
              if (cell.note !== CD.ORDER_NOTE) cell.note = "";
              CD.recheckRowOrder(row);
              closeModal();
              render();
            } else {
              input.classList.add("is-error");
              errP.textContent = t("editFormatError");
              errP.style.display = "block";
            }
          },
        },
      ],
    });
    setTimeout(() => input.focus(), 50);
  }

  function showSourceImageModal(dataUrl) {
    const wrap = document.createElement("div");
    if (dataUrl) {
      const img = document.createElement("img");
      img.src = dataUrl;
      img.alt = t("sourceModalTitle");
      img.className = "source-preview-img";
      wrap.appendChild(img);
    } else {
      wrap.textContent = t("sourceModalFail");
    }
    showDialog({ title: t("sourceModalTitle"), bodyEl: wrap, buttons: [{ label: t("btnClose") }] });
  }

  // ------------------------------------------------------------ File Pick Handlers

  const inputCamera = document.getElementById("input-camera");
  const inputGallery = document.getElementById("input-gallery");

  async function handleFileSelected(file) {
    if (!file) return;
    const faceIndex = state.pendingFace;
    state.screen = "process";
    state.processStatus = t("loadingImage");
    render();
    try {
      const decoded = await decodeImageFile(file);
      state.processStatus = t("detectingCorners");
      render();
      let autoCorners = null;
      try {
        autoCorners = await ocr.detectCorners(decoded.rgba, decoded.width, decoded.height, state.kind);
      } catch {
        autoCorners = null;
      }
      const w = decoded.width;
      const h = decoded.height;
      const defaultCorners = [
        { x: w * 0.1, y: h * 0.05 },
        { x: w * 0.9, y: h * 0.05 },
        { x: w * 0.9, y: h * 0.95 },
        { x: w * 0.1, y: h * 0.95 },
      ];
      state.cropData = {
        faceIndex,
        dataUrl: decoded.dataUrl,
        width: w,
        height: h,
        rgba: decoded.rgba,
        corners: autoCorners ? autoCorners.map((p) => ({ x: p.x, y: p.y })) : defaultCorners.map((p) => ({ x: p.x, y: p.y })),
        defaultCorners,
        autoDetected: !!autoCorners,
      };
      go("crop");
    } catch (err) {
      go("step4", { replace: true });
      showError(t("errLoadImageTitle"), err && err.message ? err.message : t("errLoadImageBody"));
    }
  }

  inputCamera.addEventListener("change", () => {
    const file = inputCamera.files && inputCamera.files[0];
    inputCamera.value = "";
    handleFileSelected(file);
  });

  inputGallery.addEventListener("change", () => {
    const file = inputGallery.files && inputGallery.files[0];
    inputGallery.value = "";
    handleFileSelected(file);
  });

  function launchCamera(faceIndex) {
    state.pendingFace = faceIndex;
    inputCamera.click();
  }

  function launchGallery(faceIndex) {
    state.pendingFace = faceIndex;
    inputGallery.click();
  }

  async function runOcrFromCrop() {
    const cd = state.cropData;
    if (!cd) return;
    const face = CD.facesOf(state.kind)[cd.faceIndex];
    state.screen = "process";
    state.processStatus = t("processing");
    render();
    try {
      const reading = await ocr.processFace(
        cd.rgba,
        cd.width,
        cd.height,
        cd.corners,
        face,
        (status) => {
          state.processStatus = status;
          const elStatus = document.getElementById("process-status-text");
          if (elStatus) elStatus.textContent = status;
        }
      );
      for (const row of reading.rows) {
        for (const cell of row.cells) {
          cell.imgUrl = rgbaToDataUrl(cell.imgRgba, cell.imgW, cell.imgH);
          cell.imgRgba = null;
        }
      }
      reading.sourceDataUrl = cd.dataUrl;
      state.faces[cd.faceIndex] = reading;
      state.cropData = null;
      state.reviewFace = cd.faceIndex;
      state.reviewBackStep = 4;
      go("review");
    } catch (err) {
      go("step4", { replace: true });
      showError(t("errReadTitle"), err && err.message ? err.message : t("errReadBody"));
    }
  }

  // ------------------------------------------------------------ Helpers for UI Rendering

  const appEl = document.getElementById("app");

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "class") node.className = v;
        else if (k === "style" && typeof v === "string") node.style.cssText = v;
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const ch of children) {
      if (ch == null || ch === false) continue;
      if (typeof ch === "string" || typeof ch === "number") node.appendChild(document.createTextNode(String(ch)));
      else node.appendChild(ch);
    }
    return node;
  }

  function renderLangToggle() {
    const cur = I18n.getLang();
    return el("div", { class: "lang-toggle", role: "group", "aria-label": "Language" },
      el("button", {
        type: "button",
        class: cur === "ja" ? "active" : "",
        onClick: () => { I18n.setLang("ja"); render(); },
      }, "日本語"),
      el("button", {
        type: "button",
        class: cur === "en" ? "active" : "",
        onClick: () => { I18n.setLang("en"); render(); },
      }, "EN"),
    );
  }

  function renderLegend() {
    return el("div", { class: "legend" },
      el("div", { style: "font-weight:700; margin-bottom:4px" }, t("legendTitle")),
      el("div", { class: "legend-row" }, el("span", { class: "swatch bg-warn" }), t("legendWarn")),
      el("div", { class: "legend-row" }, el("span", { class: "swatch bg-edit" }), t("legendEdit")),
      el("div", { class: "legend-row" }, el("span", { class: "swatch bg-err" }), t("legendErr")),
      el("div", { style: "margin-top:4px" }, t("legendOk")),
    );
  }

  function renderWizard({ step, guide, backLabel, nextLabel, nextEnabled = true, hint = null, onBack, onNext, bodyChildren }) {
    appEl.innerHTML = "";
    const header = el("div", { class: "wizard-header" },
      el("div", { class: "step-label" }, t("stepHeader", { step })),
      el("button", { type: "button", class: "btn btn-outlined btn-compact", onClick: () => showHelp(step) }, t("btnHelpShort")),
    );
    const progress = el("div", { class: "progress-track" },
      el("div", { class: "progress-bar", style: `width: ${(step / 5) * 100}%` }),
    );
    const body = el("div", { class: "screen-body" },
      el("h1", { class: "guide-title" }, guide),
      ...bodyChildren,
    );
    const footer = el("div", { class: "wizard-footer" },
      (!nextEnabled && hint) ? el("p", { class: "footer-hint" }, hint) : null,
      el("div", { class: "footer-row" },
        el("button", { type: "button", class: "btn btn-outlined btn-back", onClick: onBack }, backLabel || t("btnBack")),
        el("button", { type: "button", class: "btn btn-primary btn-next", disabled: !nextEnabled, onClick: onNext }, nextLabel || t("btnNext")),
      ),
    );
    appEl.append(header, progress, body, footer);
  }

  // ------------------------------------------------------------ Screens

  function renderStart() {
    appEl.innerHTML = "";
    const hasSession = isSessionLocked();
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

    const wrap = el("div", { class: "start-screen" },
      el("div", { class: "lang-bar" }, renderLangToggle()),
      el("img", { src: "./icons/icon-192.png", alt: t("appTitle"), class: "start-logo" }),
      el("h1", { class: "start-title" }, t("appTitle")),
      el("span", { class: "start-badge" }, t("webBadge")),
      el("p", { class: "start-subtitle", style: "white-space:pre-line" }, t("startSubtitle")),
      el("div", { class: "privacy-pill" }, t("privacyPill")),
    );

    if (hasSession) {
      wrap.appendChild(
        el("div", { class: "card card-primary" },
          el("div", { class: "card-title" }, t("hasSessionTitle")),
          el("p", null, t("ymLabel", { year: state.year, month: state.month })),
          el("p", null, t("processedSummary", { count: state.session.length })),
        )
      );
    }

    if (!hasSession && state.lastZip) {
      const lz = state.lastZip;
      wrap.appendChild(
        el("div", { class: "card" },
          el("div", { class: "card-title" }, t("savedZipTitle")),
          el("p", null, t("savedZipDesc", { zipName: lz.zipName, count: lz.count })),
          el("div", { class: "row-12", style: "margin-top:10px" },
            el("button", {
              type: "button",
              class: "btn btn-outlined btn-compact",
              style: "flex:1.6",
              onClick: async () => {
                try {
                  await Store.shareOrDownload(lz.zipName, lz.bytes, "application/zip", lz.zipName);
                } catch (err) {
                  showError(t("errShareTitle"), err && err.message ? err.message : t("errShareTitle"));
                }
              },
            }, t("btnRedownloadZip")),
            el("button", {
              type: "button",
              class: "btn-text btn-text-muted",
              onClick: async () => {
                await Store.clearLastZip();
                state.lastZip = null;
                render();
              },
            }, t("btnDismissZip")),
          ),
        )
      );
    }

    const actions = el("div", { class: "stack-12", style: "width:100%" });
    actions.appendChild(
      el("button", {
        type: "button",
        class: "btn btn-primary",
        onClick: () => {
          go(hasSession ? "step2" : "step1");
        },
      }, hasSession ? t("btnContinue") : t("btnStart"))
    );

    if (hasSession) {
      actions.appendChild(
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          onClick: () => go("zip"),
        }, t("btnFinishZipCount", { count: state.session.length }))
      );
      actions.appendChild(
        el("button", {
          type: "button",
          class: "btn btn-danger-outlined",
          onClick: () => {
            showDialog({
              title: t("newSessionTitle"),
              bodyText: t("newSessionBody", { count: state.session.length }),
              buttons: [
                { label: t("btnCancel") },
                {
                  label: t("btnClearAndStart"),
                  danger: true,
                  onClick: async () => {
                    await Store.clearSession();
                    resetAll();
                    go("start", { replace: true });
                  },
                },
              ],
            });
          },
        }, t("btnNewMonth"))
      );
    } else {
      actions.appendChild(
        el("button", { type: "button", class: "btn btn-outlined", onClick: () => showHelp(null) }, t("btnHelpLong"))
      );
      actions.appendChild(
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          onClick: () => window.open(CARD_REQUEST_FORM_URL, "_blank", "noopener"),
        }, t("btnRequestCard"))
      );
      if (!isStandalone) {
        actions.appendChild(
          el("button", { type: "button", class: "btn btn-outlined", onClick: showIosInstallGuide }, t("btnIosGuide"))
        );
      }
    }

    wrap.appendChild(actions);

    const footer = el("div", { class: "start-footer" },
      el("span", { id: "engine-status-text", class: "engine-status" }, ""),
      el("button", {
        type: "button",
        class: "btn-text btn-text-muted",
        onClick: () => window.open(PRIVACY_POLICY_URL, "_blank", "noopener"),
      }, t("btnPrivacy")),
    );
    wrap.appendChild(footer);
    appEl.appendChild(wrap);
    updateEngineBadge();
  }

  function renderStep1() {
    const locked = isSessionLocked();
    const curYear = new Date().getFullYear();

    const yearSel = el("select", {
      class: "select-box",
      disabled: locked,
      onChange: (e) => {
        state.year = parseInt(e.target.value, 10);
        state.monthTouched = true;
        render();
      },
    });
    for (let y = curYear - 5; y <= curYear + 5; y++) {
      yearSel.appendChild(el("option", { value: y, selected: y === state.year }, t("yearOpt", { y })));
    }

    const monthSel = el("select", {
      class: "select-box",
      disabled: locked,
      onChange: (e) => {
        state.month = parseInt(e.target.value, 10);
        state.monthTouched = true;
        render();
      },
    });
    for (let m = 1; m <= 12; m++) {
      monthSel.appendChild(el("option", { value: m, selected: m === state.month }, t("monthOpt", { m })));
    }

    const startSel = el("select", {
      class: "select-box",
      disabled: locked,
      onChange: (e) => {
        state.startDay = parseInt(e.target.value, 10);
        Store.savePeriod(state.startDay, state.endDay);
        render();
      },
    });
    for (let d = 1; d <= 31; d++) {
      startSel.appendChild(el("option", { value: d, selected: d === state.startDay }, t("dayOpt", { d })));
    }

    const endSel = el("select", {
      class: "select-box",
      disabled: locked,
      onChange: (e) => {
        state.endDay = parseInt(e.target.value, 10);
        Store.savePeriod(state.startDay, state.endDay);
        render();
      },
    });
    for (let d = 1; d <= 31; d++) {
      endSel.appendChild(el("option", { value: d, selected: d === state.endDay }, t("dayOpt", { d })));
    }

    const { start, end } = CD.periodBounds(state.year, state.month, state.startDay, state.endDay);

    renderWizard({
      step: 1,
      guide: t("step1Guide"),
      backLabel: t("btnToStart"),
      nextEnabled: true,
      onBack: () => go("start"),
      onNext: () => go("step2"),
      bodyChildren: [
        el("label", { class: "field-label", style: "margin-top:0" }, t("labelTargetYm")),
        el("div", { class: "select-row" }, yearSel, monthSel),
        el("label", { class: "field-label" }, t("labelPeriod")),
        el("p", { style: "margin:0 0 10px; font-size:16px" }, t("periodDesc")),
        el("div", { class: "select-row", style: "margin-bottom:10px" },
          el("span", { style: "min-width:64px; font-weight:600" }, t("labelStartDay")),
          startSel,
        ),
        el("div", { class: "select-row" },
          el("span", { style: "min-width:64px; font-weight:600" }, t("labelEndDay")),
          endSel,
        ),
        el("p", { class: "period-summary" },
          t("periodSummary", { sy: start.year, sm: start.month, sd: start.day, ey: end.year, em: end.month, ed: end.day })
        ),
        locked ? el("p", { class: "warn-text" }, t("periodLockedWarn")) : null,
      ],
    });
  }

  function renderStep2() {
    const locked = isSessionLocked();
    const input = el("input", {
      type: "text",
      class: "text-input",
      placeholder: t("placeholderName"),
      value: state.name,
      onInput: (e) => {
        state.name = e.target.value;
        Store.saveName(state.name);
        const nextBtn = appEl.querySelector(".btn-next");
        const hintEl = appEl.querySelector(".footer-hint");
        const ok = state.name.trim().length > 0;
        if (nextBtn) nextBtn.disabled = !ok;
        if (hintEl) hintEl.style.display = ok ? "none" : "block";
      },
    });

    const recentSection = state.recentNames.length > 0
      ? el("div", { style: "margin-top:20px" },
          el("p", { class: "muted-text", style: "margin:0 0 8px" }, t("recentNamesLabel")),
          el("div", { class: "stack-12" },
            ...state.recentNames.slice(0, 6).map((n) =>
              el("button", {
                type: "button",
                class: "btn btn-outlined",
                onClick: () => {
                  state.name = n;
                  Store.saveName(n);
                  render();
                },
              }, n)
            )
          ),
        )
      : null;

    renderWizard({
      step: 2,
      guide: t("step2Guide"),
      backLabel: locked ? t("btnToStart") : t("btnBack"),
      nextEnabled: state.name.trim().length > 0,
      hint: t("step2Hint"),
      onBack: () => go(locked ? "start" : "step1"),
      onNext: () => go("step3"),
      bodyChildren: [
        locked
          ? el("p", { class: "muted-text", style: "margin:0 0 10px" },
              t("lockedPeriodBanner", { ym: t("ymLabel", { year: state.year, month: state.month }) })
            )
          : null,
        el("label", { class: "field-label", style: "margin-top:0" }, t("labelName")),
        input,
        recentSection,
      ],
    });
  }

  function renderStep3() {
    const hasReadings = Object.keys(state.faces).length > 0;
    const kinds = [CD.CARD_KINDS.C20, CD.CARD_KINDS.E];

    const buttons = kinds.map((k) => {
      const selected = state.kindChosen && state.kind === k.id;
      const label = I18n.cardLabel(k.id);
      return el("button", {
        type: "button",
        class: `btn btn-large-choice ${selected ? "btn-primary" : "btn-outlined"}`,
        style: "margin-bottom:12px",
        onClick: () => {
          if (state.kind !== k.id) {
            state.kind = k.id;
            state.faces = {};
          }
          state.kindChosen = true;
          render();
        },
      }, selected ? `✓ ${label}` : label);
    });

    renderWizard({
      step: 3,
      guide: t("step3Guide"),
      nextEnabled: state.kindChosen,
      hint: t("step3Hint"),
      onBack: () => go("step2"),
      onNext: () => go("step4"),
      bodyChildren: [
        ...buttons,
        el("p", { class: hasReadings ? "warn-text" : "muted-text", style: "margin-top:8px" }, t("kindChangeWarn")),
      ],
    });
  }

  function renderStep4() {
    const faces = CD.facesOf(state.kind);
    const nextFace = faces.find((f) => !state.faces[f.index]);
    const allRead = !nextFace;

    const cards = faces.map((face) => {
      const reading = state.faces[face.index];
      const isNext = nextFace && face.index === nextFace.index;
      const fTitle = I18n.faceTitle(state.kind, face.index);
      const fShort = I18n.faceShort(state.kind, face.index);
      if (reading) {
        return el("div", { class: "card" },
          el("div", { class: "card-title" }, fTitle),
          el("p", { class: "ok-text" }, t("statusReadOk")),
          el("div", { class: "row-12", style: "margin-top:10px" },
            el("button", {
              type: "button",
              class: "btn btn-outlined",
              onClick: () => {
                state.reviewFace = face.index;
                state.reviewBackStep = 4;
                go("review");
              },
            }, t("btnReviewEdit")),
            el("button", {
              type: "button",
              class: "btn btn-outlined",
              onClick: () => {
                showDialog({
                  title: t("retakeTitle", { face: fShort }),
                  bodyText: t("retakeBody"),
                  buttons: [
                    { label: t("btnCancelShort") },
                    { label: t("btnGallery"), onClick: () => launchGallery(face.index) },
                    { label: t("btnCamera"), onClick: () => launchCamera(face.index) },
                  ],
                });
              },
            }, t("btnRetake")),
          ),
        );
      }
      return el("div", { class: "card" },
        el("div", { class: "card-title" }, fTitle),
        el("p", { class: "muted-text" }, t("statusNotRead")),
        el("div", { class: "stack-12", style: "margin-top:10px" },
          el("button", {
            type: "button",
            class: `btn ${isNext ? "btn-primary" : "btn-outlined"}`,
            onClick: () => launchCamera(face.index),
          }, t("btnCamera")),
          el("button", {
            type: "button",
            class: "btn btn-outlined",
            onClick: () => launchGallery(face.index),
          }, t("btnGallery")),
        ),
      );
    });

    renderWizard({
      step: 4,
      guide: nextFace
        ? t("step4GuideNext", { face: I18n.faceShort(state.kind, nextFace.index) })
        : t("step4GuideDone"),
      nextEnabled: allRead,
      hint: t("step4Hint"),
      onBack: () => go("step3"),
      onNext: () => go("step5"),
      bodyChildren: [
        ...cards,
        el("p", { class: "muted-text", style: "margin-top:6px" }, t("step4Tip")),
      ],
    });
  }

  function renderCrop() {
    appEl.innerHTML = "";
    const cd = state.cropData;
    if (!cd) {
      state.screen = "step4";
      render();
      return;
    }

    const guideP = el("p", { class: "crop-guide" },
      cd.autoDetected ? t("cropGuideAuto") : t("cropGuideManual")
    );

    const img = el("img", { src: cd.dataUrl, alt: "timecard" });
    const canvas = el("canvas", { class: "crop-canvas" });
    const stage = el("div", { class: "crop-stage" }, img, canvas);
    const stageWrap = el("div", { class: "crop-stage-wrap" }, stage);

    const draw = () => {
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const sx = rect.width / cd.width;
      const sy = rect.height / cd.height;
      const pts = cd.corners.map((p) => ({ x: p.x * sx, y: p.y * sy }));

      ctx.strokeStyle = "#2962FF";
      ctx.lineWidth = 3;
      ctx.beginPath();
      pts.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.stroke();

      for (const p of pts) {
        ctx.fillStyle = "rgba(41, 98, 255, 0.34)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, 20, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#2962FF";
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    };

    let activeIdx = -1;
    function getPos(ev) {
      const rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top, rect };
    }

    canvas.addEventListener("pointerdown", (ev) => {
      const { x, y, rect } = getPos(ev);
      if (rect.width <= 0 || rect.height <= 0) return;
      const sx = rect.width / cd.width;
      const sy = rect.height / cd.height;
      let best = -1;
      let bestD = Infinity;
      cd.corners.forEach((p, i) => {
        const d = Math.hypot(p.x * sx - x, p.y * sy - y);
        if (d < bestD) { bestD = d; best = i; }
      });
      if (bestD <= 54) {
        activeIdx = best;
        canvas.setPointerCapture(ev.pointerId);
        ev.preventDefault();
      }
    });

    canvas.addEventListener("pointermove", (ev) => {
      if (activeIdx < 0) return;
      ev.preventDefault();
      const { x, y, rect } = getPos(ev);
      const nx = Math.max(0, Math.min(cd.width, (x / rect.width) * cd.width));
      const ny = Math.max(0, Math.min(cd.height, (y / rect.height) * cd.height));
      cd.corners[activeIdx] = { x: nx, y: ny };
      draw();
    });

    const endDrag = () => { activeIdx = -1; };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);

    const layoutAndDraw = () => {
      const wrapRect = stageWrap.getBoundingClientRect();
      if (wrapRect.width <= 0 || wrapRect.height <= 0) return;
      const maxW = Math.max(160, wrapRect.width - 12);
      const maxH = Math.max(160, wrapRect.height - 12);
      const scale = Math.min(maxW / cd.width, maxH / cd.height);
      img.style.width = `${Math.round(cd.width * scale)}px`;
      img.style.height = `${Math.round(cd.height * scale)}px`;
      requestAnimationFrame(draw);
    };

    img.addEventListener("load", layoutAndDraw);
    window.addEventListener("resize", layoutAndDraw);
    activeScreenCleanup = () => {
      window.removeEventListener("resize", layoutAndDraw);
    };

    const resetBtn = cd.autoDetected
      ? el("button", {
          type: "button",
          class: "btn btn-outlined btn-compact",
          style: "align-self:center",
          onClick: () => {
            cd.corners = cd.defaultCorners.map((p) => ({ x: p.x, y: p.y }));
            draw();
          },
        }, t("btnResetGuide"))
      : null;

    const btnRow = el("div", { class: "footer-row" },
      el("button", {
        type: "button",
        class: "btn btn-outlined btn-back",
        onClick: () => { state.cropData = null; go("step4"); },
      }, t("btnBack")),
      el("button", {
        type: "button",
        class: "btn btn-primary btn-next",
        onClick: runOcrFromCrop,
      }, t("btnReadRange")),
    );

    appEl.appendChild(
      el("div", { class: "crop-screen" }, guideP, stageWrap, resetBtn, btnRow)
    );
    if (img.complete) requestAnimationFrame(layoutAndDraw);
  }

  function renderProcess() {
    appEl.innerHTML = "";
    appEl.appendChild(
      el("div", { class: "loading-center" },
        el("div", { class: "spinner" }),
        el("p", { id: "process-status-text", style: "font-size:20px; font-weight:700" }, state.processStatus || t("processing")),
      )
    );
  }

  function renderReview() {
    appEl.innerHTML = "";
    const reading = state.faces[state.reviewFace];
    const backLabel = state.reviewBackStep === 5 ? t("reviewBackSummary") : t("reviewBackStep4");

    const body = el("div", { class: "screen-body" });
    if (!reading) {
      body.appendChild(el("p", null, t("noData")));
    } else {
      const fTitle = I18n.faceTitle(state.kind, reading.face.index);
      body.appendChild(el("h2", { style: "margin:0 0 6px; font-size:21px; color:var(--primary)" },
        `${fTitle}  ${t("ymLabel", { year: state.year, month: state.month })}`
      ));
      if (state.name.trim()) {
        body.appendChild(el("p", { style: "margin:0 0 8px" }, t("namePrefix", { name: state.name })));
      }
      if (reading.sourceDataUrl) {
        body.appendChild(
          el("button", {
            type: "button",
            class: "btn btn-outlined",
            style: "margin-bottom:10px",
            onClick: () => showSourceImageModal(reading.sourceDataUrl),
          }, t("btnViewSource"))
        );
      }
      body.appendChild(el("p", { style: "margin:0 0 6px; font-size:16px" }, t("reviewInstruction")));
      body.appendChild(renderLegend());

      const sep = I18n.getLang() === "en" ? ", " : "、";
      const invalidDays = reading.rows
        .filter((r) => r.day != null && !CD.dateOf(state.kind, r.day, state.year, state.month, state.startDay, state.endDay) && r.cells.some((c) => c.text))
        .map((r) => t("dayOpt", { d: r.day }));
      if (invalidDays.length > 0) {
        body.appendChild(el("p", { class: "err-text" },
          t("invalidDaysWarn", { month: state.month, days: invalidDays.join(sep) })
        ));
      }

      const table = el("table", { class: "ocr-table" });
      table.appendChild(
        el("thead", null,
          el("tr", null,
            el("th", null, t("colDate")),
            el("th", null, t("colIn1")),
            el("th", null, t("colOut1")),
            el("th", null, t("colIn2")),
            el("th", null, t("colOut2")),
            el("th", null, t("colWork")),
          )
        )
      );
      const tbody = el("tbody");
      for (const row of reading.rows) {
        if (row.day == null) continue;
        const valid = !!CD.dateOf(state.kind, row.day, state.year, state.month, state.startDay, state.endDay);
        const times = row.cells.map((c) => c.text);
        const wt = CD.workTime(times);
        const anyTime = times.some((x) => x.length > 0);
        const tr = el("tr");
        const outMark = I18n.getLang() === "en" ? "*" : "※";
        tr.appendChild(el("td", null,
          I18n.formatDateLabel(state.kind, row.day, state.year, state.month, state.startDay, state.endDay) + (!valid && anyTime ? outMark : "")
        ));
        for (const cell of row.cells) {
          const cls = ["clickable"];
          if (cell.flagged) cls.push("bg-warn");
          else if (cell.edited) cls.push("bg-edit");
          tr.appendChild(el("td", {
            class: cls.join(" "),
            onClick: () => showEditCellModal(row, cell),
          }, cell.text));
        }
        tr.appendChild(el("td", {
          class: anyTime && wt.incomplete ? "bg-err" : "",
        }, !anyTime ? "" : wt.incomplete ? "?" : CD.formatHm(wt.minutes)));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
    }

    const footer = el("div", { class: "wizard-footer" },
      el("button", {
        type: "button",
        class: "btn btn-primary",
        onClick: () => go(state.reviewBackStep === 5 ? "step5" : "step4"),
      }, backLabel),
    );
    appEl.append(body, footer);
  }

  function renderStep5() {
    const nameOk = state.name.trim().length > 0;
    const fileName = I18n.excelFileName(state.month, state.name);

    const lines = [];
    for (const faceIdx of Object.keys(state.faces)) {
      const reading = state.faces[faceIdx];
      if (!reading) continue;
      for (const row of reading.rows) {
        if (row.day == null) continue;
        const date = CD.dateOf(state.kind, row.day, state.year, state.month, state.startDay, state.endDay);
        let key;
        if (date) {
          key = date.epochDay * 10;
        } else {
          const targetYm = row.day < state.startDay ? CD.plusMonth(state.year, state.month, 1) : { year: state.year, month: state.month };
          const endD = CD.makeDate(targetYm.year, targetYm.month, CD.daysInMonth(targetYm.year, targetYm.month));
          key = endD.epochDay * 10 + 5;
        }
        const times = row.cells.map((c) => c.text);
        lines.push({
          sortKey: key,
          label: I18n.formatDateLabel(state.kind, row.day, state.year, state.month, state.startDay, state.endDay),
          times,
          wt: CD.workTime(times),
          valid: !!date,
        });
      }
    }
    lines.sort((a, b) => a.sortKey - b.sortKey);
    const worked = lines.filter((l) => l.times.some((x) => x.length > 0));
    const total = worked.reduce((acc, l) => acc + l.wt.minutes, 0);
    const incomplete = worked.filter((l) => l.wt.incomplete).length;
    const invalidCount = worked.filter((l) => !l.valid).length;

    let flaggedCount = 0;
    for (const r of Object.values(state.faces)) {
      if (!r) continue;
      for (const row of r.rows) for (const c of row.cells) if (c.flagged) flaggedCount++;
    }

    async function doCreate() {
      state.summaryBusy = true;
      render();
      try {
        const { bytes, message } = await Xlsx.buildExcel(state);
        await Store.saveExcelFile(state.year, state.month, fileName, bytes);
        upsertSession({ employee: state.name.trim(), fileName });
        Store.saveSessionMeta(state.year, state.month, state.session);
        state.recentNames = Store.addRecentName(state.name.trim());
        state.excelDone = { fileName, message };
        state.summaryBusy = false;
        go("excelDone");
      } catch (err) {
        state.summaryBusy = false;
        render();
        showError(t("errCreateExcelTitle"), err && err.message ? err.message : t("errCreateExcelTitle"));
      }
    }

    const reviewButtons = CD.facesOf(state.kind)
      .filter((f) => !!state.faces[f.index])
      .map((f) =>
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          style: "margin-bottom:8px",
          onClick: () => {
            state.reviewFace = f.index;
            state.reviewBackStep = 5;
            go("review");
          },
        }, t("btnReviewFace", { face: I18n.faceShort(state.kind, f.index) }))
      );

    const table = el("table", { class: "ocr-table" },
      el("thead", null,
        el("tr", null,
          el("th", null, t("colDate")),
          el("th", null, t("colIn1")),
          el("th", null, t("colOut1")),
          el("th", null, t("colIn2")),
          el("th", null, t("colOut2")),
          el("th", null, t("colWork")),
        )
      ),
      el("tbody", null,
        ...worked.map((l) =>
          el("tr", null,
            el("td", null, l.label),
            ...l.times.map((x) => el("td", null, x)),
            el("td", { class: l.wt.incomplete ? "bg-err" : "" }, l.wt.incomplete ? "?" : CD.formatHm(l.wt.minutes)),
          )
        )
      ),
    );

    renderWizard({
      step: 5,
      guide: t("step5Guide"),
      nextLabel: state.summaryBusy ? t("btnCreating") : t("btnCreateExcel"),
      nextEnabled: nameOk && !state.summaryBusy,
      hint: !nameOk ? t("step5HintNoName") : null,
      onBack: () => go("step4"),
      onNext: () => {
        if (state.session.some((e) => e.fileName === fileName)) {
          showDialog({
            title: t("overwriteTitle"),
            bodyText: t("overwriteBody", { fileName }),
            buttons: [
              { label: t("btnCancel") },
              { label: t("btnOverwrite"), onClick: doCreate },
            ],
          });
        } else {
          doCreate();
        }
      },
      bodyChildren: [
        el("p", { style: "margin:0 0 4px; font-weight:700; font-size:20px" }, t("ymLabel", { year: state.year, month: state.month })),
        nameOk ? el("p", { style: "margin:0 0 8px" }, t("namePrefix", { name: state.name })) : null,
        flaggedCount > 0
          ? el("p", { class: "warn-text" }, t("flaggedCountWarn", { count: flaggedCount }))
          : el("p", { class: "ok-text" }, t("flaggedCountOk")),
        ...reviewButtons,
        renderLegend(),
        el("p", { style: "margin:10px 0 4px" }, t("workedDays", { count: worked.length })),
        el("p", { style: "margin:0 0 8px" }, t("totalWorkTime", { hm: CD.formatHm(total), hours: (total / 60).toFixed(2) })),
        incomplete > 0 ? el("p", { class: "err-text" }, t("incompleteDaysWarn", { count: incomplete })) : null,
        invalidCount > 0 ? el("p", { class: "err-text" }, t("outsidePeriodWarn")) : null,
        table,
        el("p", { style: "font-size:16px" }, t("excelFileNameLabel", { name: nameOk ? fileName : t("enterNamePlaceholder") })),
      ],
    });
  }

  function renderExcelDone() {
    appEl.innerHTML = "";
    const info = state.excelDone;
    if (!info) { state.screen = "start"; render(); return; }

    const body = el("div", { class: "screen-body", style: "text-align:center; padding-top:24px" },
      el("h1", { style: "margin:0 0 12px; font-size:26px; color:var(--ok)" }, t("excelDoneTitle")),
      el("p", { style: "font-weight:700; font-size:20px; margin:0 0 12px" }, info.fileName),
      el("p", { style: "white-space:pre-line; text-align:left; font-size:17px" }, info.message),
      el("div", { class: "card card-primary", style: "text-align:left; margin:16px 0 24px" },
        el("div", { class: "card-title" }, t("ymLabel", { year: state.year, month: state.month })),
        el("p", null, t("processedEmployees", { count: state.session.length })),
        el("p", null, t("createdExcelCount", { count: state.session.length })),
      ),
      el("div", { class: "stack-12" },
        el("button", {
          type: "button",
          class: "btn btn-primary",
          onClick: () => {
            nextEmployee();
            go("step2");
          },
        }, t("btnNextEmployee")),
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          onClick: () => {
            state.zipError = null;
            go("zip");
          },
        }, t("btnFinishZip")),
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          onClick: async () => {
            try {
              const bytes = await Store.getExcelFile(state.year, state.month, info.fileName);
              if (!bytes) throw new Error(t("errShareTitle"));
              await Store.shareOrDownload(
                info.fileName,
                bytes,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                info.fileName
              );
            } catch (err) {
              showError(t("errShareTitle"), err && err.message ? err.message : t("errShareTitle"));
            }
          },
        }, t("btnShareSingleExcel")),
      ),
    );
    appEl.appendChild(body);
  }

  function renderZip() {
    appEl.innerHTML = "";
    const folder = I18n.folderName(state.year, state.month);

    async function runZip() {
      state.zipBusy = true;
      state.zipError = null;
      state.zipProgress = t("zipCreating");
      render();
      try {
        const entries = state.session.slice();
        const year = state.year;
        const month = state.month;
        const { zipName, bytes } = await Xlsx.buildZip(
          year,
          month,
          entries,
          (fname) => Store.getExcelFile(year, month, fname),
          (i, n) => {
            state.zipProgress = t("zipCreatingStep", { i, n });
            const elP = document.getElementById("zip-progress-text");
            if (elP) elP.textContent = state.zipProgress;
          }
        );
        const count = entries.length;
        await Store.clearSession();
        await Store.saveLastZip(zipName, count, bytes);
        resetAll();
        const savedZip = { zipName, count, bytes };
        state.doneZip = savedZip;
        state.lastZip = savedZip;
        state.zipBusy = false;
        go("done");
      } catch (err) {
        state.zipBusy = false;
        state.zipError = err && err.message ? err.message : t("zipTitle");
        render();
      }
    }

    const body = el("div", { class: "screen-body" },
      el("h1", { style: "margin:4px 0 12px; font-size:26px; color:var(--primary)" }, t("zipTitle")),
      el("p", { style: "margin:0 0 6px" }, t("zipDesc", { folder, count: state.session.length })),
      el("p", { class: "muted-text", style: "margin:0 0 12px" }, t("zipFolderLabel", { folder })),
    );

    if (state.session.length === 0) {
      body.appendChild(el("p", { class: "muted-text" }, t("zipEmpty")));
    } else {
      for (const e of state.session) {
        body.appendChild(
          el("div", { class: "session-item" },
            el("span", { class: "session-item-name" }, `・${e.fileName}`),
            el("button", {
              type: "button",
              class: "btn-text btn-text-danger",
              disabled: state.zipBusy,
              onClick: () => {
                state.session = state.session.filter((x) => x.fileName !== e.fileName);
                if (!state.removedSession.some((x) => x.fileName === e.fileName)) {
                  state.removedSession.push(e);
                }
                Store.saveSessionMeta(state.year, state.month, state.session);
                render();
              },
            }, t("btnDelete")),
          )
        );
      }
    }

    if (state.removedSession.length > 0) {
      const removedCard = el("div", { class: "card", style: "margin-top:16px" },
        el("div", { class: "card-title", style: "font-size:16px" }, t("removedTitle")),
      );
      for (const e of state.removedSession) {
        removedCard.appendChild(
          el("div", { class: "session-item" },
            el("span", { class: "session-item-name muted-text" }, `・${e.fileName}`),
            el("button", {
              type: "button",
              class: "btn-text",
              disabled: state.zipBusy,
              onClick: () => {
                state.removedSession = state.removedSession.filter((x) => x.fileName !== e.fileName);
                upsertSession(e);
                Store.saveSessionMeta(state.year, state.month, state.session);
                render();
              },
            }, t("btnRestore")),
          )
        );
      }
      body.appendChild(removedCard);
    }

    if (state.zipBusy) {
      body.appendChild(
        el("div", { style: "display:flex; align-items:center; gap:12px; margin:16px 0" },
          el("div", { class: "spinner", style: "width:28px; height:28px; border-width:4px" }),
          el("span", { id: "zip-progress-text" }, state.zipProgress),
        )
      );
    }

    if (state.zipError) {
      body.appendChild(el("p", { class: "err-text" }, t("zipFailPrefix", { msg: state.zipError })));
      body.appendChild(el("p", { class: "muted-text" }, t("zipFailNote")));
    }

    body.appendChild(
      el("div", { class: "stack-12", style: "margin-top:20px" },
        el("button", {
          type: "button",
          class: "btn btn-primary",
          disabled: state.zipBusy || state.session.length === 0,
          onClick: runZip,
        }, state.zipError ? t("btnRetryZip") : t("btnCreateZip")),
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          disabled: state.zipBusy,
          onClick: () => {
            if (state.session.length === 0) state.removedSession = [];
            go("start");
          },
        }, t("btnBackKeepWorking")),
      )
    );

    appEl.appendChild(body);
  }

  function renderDone() {
    appEl.innerHTML = "";
    const z = state.doneZip;
    if (!z) { go("start", { replace: true }); return; }

    const body = el("div", { class: "screen-body", style: "text-align:center; padding-top:28px" },
      el("h1", { style: "margin:0 0 12px; font-size:26px; color:var(--ok)" }, t("doneTitle")),
      el("p", { style: "font-weight:700; font-size:20px; margin:0 0 8px" }, z.zipName),
      el("p", { style: "margin:0 0 10px" }, t("doneEmployees", { count: z.count })),
      el("p", { class: "muted-text", style: "margin:0 0 24px" }, t("doneAutoCleanNote")),
      el("div", { class: "stack-12" },
        el("button", {
          type: "button",
          class: "btn btn-primary",
          onClick: async () => {
            try {
              await Store.shareOrDownload(z.zipName, z.bytes, "application/zip", z.zipName);
            } catch (err) {
              showError(t("errShareTitle"), err && err.message ? err.message : t("errShareTitle"));
            }
          },
        }, t("btnShareZip")),
        el("button", {
          type: "button",
          class: "btn btn-outlined",
          onClick: () => {
            state.doneZip = null;
            go("start");
          },
        }, t("btnBackStart")),
      ),
    );
    appEl.appendChild(body);
  }

  function render() {
    if (activeScreenCleanup) {
      activeScreenCleanup();
      activeScreenCleanup = null;
    }
    appEl.classList.toggle("is-crop", state.screen === "crop");
    document.documentElement.lang = I18n.getLang();
    document.title = t("pageTitle");
    switch (state.screen) {
      case "start": renderStart(); break;
      case "step1": renderStep1(); break;
      case "step2": renderStep2(); break;
      case "step3": renderStep3(); break;
      case "step4": renderStep4(); break;
      case "step5": renderStep5(); break;
      case "crop": renderCrop(); break;
      case "process": renderProcess(); break;
      case "review": renderReview(); break;
      case "excelDone": renderExcelDone(); break;
      case "zip": renderZip(); break;
      case "done": renderDone(); break;
      default: renderStart(); break;
    }
  }

  window.addEventListener("popstate", (ev) => {
    closeModal();
    if (ev.state && ev.state.tcScreen) {
      const target = ev.state.tcScreen;
      // Avoid jumping back into a stale process/crop state without data
      if ((target === "crop" && !state.cropData) || target === "process") {
        state.screen = "step4";
      } else if (target === "done" && !state.doneZip) {
        state.screen = "start";
      } else {
        state.screen = target;
      }
      render();
      return;
    }
    if (state.screen !== "start") {
      if (state.screen === "zip" && state.session.length === 0) state.removedSession = [];
      state.screen = backOfScreen(state.screen);
      try {
        history.pushState({ tcScreen: state.screen }, "");
      } catch {
        // ignore
      }
      render();
    }
  });

  window.addEventListener("beforeunload", (ev) => {
    if (Object.keys(state.faces).length > 0) {
      ev.preventDefault();
      ev.returnValue = "";
    }
  });

  // ------------------------------------------------------------ Boot

  async function boot() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
    ocr.start().catch(() => {});

    const [restored, lastZip] = await Promise.all([
      Store.loadSession(),
      Store.loadLastZip(),
    ]);
    if (restored) {
      state.year = restored.year;
      state.month = restored.month;
      state.monthTouched = true;
      state.session = restored.entries;
    }
    if (lastZip) {
      state.lastZip = lastZip;
    }
    go("start", { replace: true });
  }

  boot();
})();
