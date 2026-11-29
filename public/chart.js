'use strict';

window.KlineChart = (function () {
  const RIGHT_AXIS_W = 64;
  const MAIN_PAD_TOP = 18;
  const MAIN_PAD_BOT = 22;

  function getThemeColors(opts = {}) {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const up = opts.upColor || (isLight ? '#dc3535' : '#df3c3c');
    const down = opts.downColor || (isLight ? '#13a14b' : '#1cc25d');
    return {
      isLight,
      bg: isLight ? '#ffffff' : '#151515',
      grid: isLight ? '#ebedf0' : '#232323',
      axisLine: isLight ? '#d0d2d6' : '#2b2b2b',
      axisText: isLight ? '#666870' : '#969696',
      axisUp: isLight ? '#c53030' : '#b84242',
      axisDown: isLight ? '#15803d' : '#249956',
      crosshair: isLight ? '#7a808c' : '#6e6e6e',
      crossTagBg: '#1f70c6',
      crossTagText: '#ffffff',
      tooltipBg: isLight ? 'rgba(255,255,255,0.95)' : 'rgba(26,26,26,0.92)',
      tooltipBorder: isLight ? '#c8cad0' : '#363636',
      cyan: isLight ? '#0b7bb5' : '#3ca8dc',
      up,
      down,
      flat: isLight ? '#4c4e56' : '#b8b8b8',
      ma5: isLight ? '#222222' : '#d8d8d8',
      ma10: isLight ? '#b88212' : '#d9a726',
      ma20: isLight ? '#b53bc9' : '#c458d6',
      ma60: isLight ? '#13a14b' : '#24b562',
      boll: '#a88424',
      gapFill: isLight ? 'rgba(130, 130, 130, 0.16)' : 'rgba(155, 155, 155, 0.16)',
      gapText: isLight ? '#666666' : '#9e9e9e',
      limitUp: opts.limitUpColor || '#ffd000',
      limitDown: opts.limitDownColor || '#9b4dff',
      brokenUp: opts.brokenUpColor || '#f272bc',
      priedDown: opts.priedDownColor || '#a8b4f8',
      costLine: '#d9a726',
      drawLine: '#3ca8dc'
    };
  }

  function resolveMaColor(color, isLight) {
    const hex = String(color || '#d8d8d8').trim();
    if (!isLight) return hex;
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    const r = parseInt(m[1].slice(0, 2), 16);
    const g = parseInt(m[1].slice(2, 4), 16);
    const b = parseInt(m[1].slice(4, 6), 16);
    const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (luma > 0.78) return '#222222';
    return hex;
  }

  function fmtPrice(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '--';
    return Math.abs(v) >= 10 ? v.toFixed(2) : v.toFixed(3);
  }

  function fmtVol(v) {
    if (!Number.isFinite(v)) return '--';
    const abs = Math.abs(v);
    if (abs >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (abs >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(Math.round(v));
  }

  function fmtAmt(v) {
    if (!Number.isFinite(v)) return '--';
    const abs = Math.abs(v);
    if (abs >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (abs >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(Math.round(v));
  }

  class ChartEngine {
    constructor(mainCanvas, subCanvas, onHoverBar) {
      this.mainCanvas = mainCanvas;
      this.subCanvas = subCanvas;
      this.mainCtx = mainCanvas.getContext('2d');
      this.subCtx = subCanvas.getContext('2d');
      this.onHoverBar = onHoverBar;

      this.bars = [];
      this.ind = null;
      this.trades = []; // { barIdx, side: 'buy'|'sell', price }
      this.costPrice = null;
      this.period = 'day';
      this.revealedDates = null;

      // View window (number of visible bars and right offset from end)
      this.visibleCount = 85;
      this.rightOffset = 0; // 0 = pinned to latest bar

      // Display toggles & Tonghuashun chart preferences
      this.opts = {
        ma5: true, ma10: true, ma20: true, ma60: false,
        maList: [
          { id: 'ma_1', period: 5, color: '#d8d8d8', enabled: true },
          { id: 'ma_2', period: 10, color: '#d9a726', enabled: true },
          { id: 'ma_3', period: 20, color: '#c458d6', enabled: true },
          { id: 'ma_4', period: 60, color: '#24b562', enabled: false }
        ],
        boll: false, gap: true, limit: true,
        difficulty: 'full',
        sub1: 'VOL', sub2: 'MACD',
        clickToggleCrosshair: true,
        tooltipMode: 'normal', // 'normal' | 'hide'
        upColor: '#df3c3c',
        downColor: '#1cc25d',
        limitUpColorOn: true,
        limitDownColorOn: true,
        brokenUpColorOn: true,
        priedDownColorOn: false,
        limitUpColor: '#ffd000',
        limitDownColor: '#9b4dff',
        brokenUpColor: '#f272bc',
        priedDownColor: '#a8b4f8'
      };

      // Crosshair, Shift-ruler, right-click range stats & drag state
      this.crosshairVisible = true;
      this.mouse = { inside: false, x: 0, y: 0, canvas: null, barIdx: -1 };
      this.dragging = false;
      this.dragStartX = 0;
      this.dragStartY = 0;
      this.dragMoved = false;
      this.dragStartOffset = 0;
      this.shiftRuler = null; // { startIdx, startPrice, endIdx, endPrice, active }
      this.rangeStats = null; // { startIdx, endIdx, active }

      // Unified cross-timeframe drawings:
      // [{ id, type: 'hline'|'tline'|'ray'|'measure', points:[{t,price}], color, lineWidth, dashed, locked }]
      this.drawMode = null; // null | 'hline' | 'tline' | 'ray' | 'measure'
      this.pendingPoints = []; // [{ t, price }]
      this.drawings = [];
      this.selectedDrawingId = null;
      this.magnetEnabled = true;
      this.snapPreview = null; // { x, y, label }
      this.dragDrawing = null;
      this.shiftPressed = false;
      this._drawIdSeq = 1;

      // Cached main plot metrics
      this.plot = { w: 0, h: 0, start: 0, end: 0, minP: 0, maxP: 1, stepX: 10 };

      this._bindEvents();
      this.resize();
    }

    _ensureCustomMa() {
      if (!this.ind || !this.bars.length) return;
      if (!this.ind.customMa) this.ind.customMa = {};
      const list = Array.isArray(this.opts.maList) ? this.opts.maList : [];
      let closes = null;
      for (const item of list) {
        const p = Math.floor(Number(item?.period));
        if (!Number.isFinite(p) || p < 1 || p > 500) continue;
        if (!this.ind.customMa[p]) {
          if (!closes) closes = this.bars.map(b => b.close);
          this.ind.customMa[p] = window.Indicators.sma(closes, p);
        }
      }
    }

    setData(bars, limitPct, period, trades = [], costPrice = null, revealedDates = null) {
      const prevLen = this.bars.length;
      const periodChanged = this.period !== period;
      this.bars = bars || [];
      this.period = period;
      this.trades = trades || [];
      this.costPrice = costPrice;
      this.revealedDates = revealedDates;
      const periods = Array.isArray(this.opts.maList) ? this.opts.maList.map(m => m.period) : [];
      this.ind = this.bars.length ? window.Indicators.computeAll(this.bars, limitPct, periods) : null;

      if (periodChanged || prevLen === 0) {
        this.rightOffset = 0;
        this.rangeStats = null;
        this.shiftRuler = null;
      } else if (this.rightOffset > 0) {
        this.rightOffset = Math.min(this.rightOffset, Math.max(0, this.bars.length - 10));
      }
      this.render();
      this._emitHover(this.bars.length - 1);
      this._emitSelection();
    }

    setOptions(patch) {
      Object.assign(this.opts, patch);
      this._ensureCustomMa();
      this.render();
      const idx = this.mouse.inside && this.mouse.barIdx >= 0 ? this.mouse.barIdx : this.bars.length - 1;
      this._emitHover(idx);
    }

    setDrawMode(mode) {
      this.drawMode = this.drawMode === mode ? null : mode;
      this.pendingPoints = [];
      this.snapPreview = null;
      if (this.drawMode) {
        this.selectedDrawingId = null;
        this._emitSelection();
      }
      this.render();
      return this.drawMode;
    }

    setMagnet(enabled) {
      this.magnetEnabled = !!enabled;
      if (!this.magnetEnabled) this.snapPreview = null;
      this.render();
      return this.magnetEnabled;
    }

    exportDrawings() {
      return this.drawings.map(d => ({
        id: d.id,
        type: d.type,
        points: d.points.map(p => ({ t: p.t, price: p.price })),
        color: d.color,
        lineWidth: d.lineWidth,
        dashed: !!d.dashed,
        locked: !!d.locked
      }));
    }

    importDrawings(list) {
      if (!Array.isArray(list)) return;
      this.drawings = list.map((d, idx) => ({
        id: d.id || `d_${idx + 1}`,
        type: d.type,
        points: Array.isArray(d.points) ? d.points.map(p => ({ t: p.t, price: p.price })) : [],
        color: d.color || '#3ca8dc',
        lineWidth: d.lineWidth || 1.5,
        dashed: !!d.dashed,
        locked: !!d.locked
      }));
      this._drawIdSeq = this.drawings.length + 10;
      this.selectedDrawingId = null;
      this._emitSelection();
      this.render();
    }

    clearDrawings() {
      this.drawings = [];
      this.pendingPoints = [];
      this.selectedDrawingId = null;
      this.snapPreview = null;
      this.dragDrawing = null;
      this._emitSelection();
      window.dispatchEvent(new CustomEvent('chart-drawings-changed'));
      this.render();
    }

    getSelectedDrawing() {
      return this.drawings.find(d => d.id === this.selectedDrawingId) || null;
    }

    updateSelectedDrawing(patch) {
      const d = this.getSelectedDrawing();
      if (!d) return null;
      Object.assign(d, patch);
      this.render();
      this._emitSelection();
      window.dispatchEvent(new CustomEvent('chart-drawings-changed'));
      return d;
    }

    deleteSelectedDrawing() {
      if (!this.selectedDrawingId) return false;
      const before = this.drawings.length;
      this.drawings = this.drawings.filter(d => d.id !== this.selectedDrawingId);
      this.selectedDrawingId = null;
      this.dragDrawing = null;
      this._emitSelection();
      window.dispatchEvent(new CustomEvent('chart-drawings-changed'));
      this.render();
      return this.drawings.length < before;
    }

    deselectDrawing() {
      const had = this.selectedDrawingId || this.drawMode || this.shiftRuler || this.rangeStats;
      if (!had) return;
      this.selectedDrawingId = null;
      this.drawMode = null;
      this.pendingPoints = [];
      this.snapPreview = null;
      this.shiftRuler = null;
      this.rangeStats = null;
      window.dispatchEvent(new CustomEvent('chart-drawmode-change', { detail: null }));
      this._emitSelection();
      this.render();
    }

    zoomIn() {
      this.visibleCount = Math.max(16, Math.round(this.visibleCount * 0.8));
      this.render();
      this._emitSelection();
    }

    zoomOut() {
      this.visibleCount = Math.min(600, Math.round(this.visibleCount * 1.25));
      this.render();
      this._emitSelection();
    }

    zoomReset() {
      this.visibleCount = 85;
      this.rightOffset = 0;
      this.render();
      this._emitSelection();
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      for (const c of [this.mainCanvas, this.subCanvas]) {
        const rect = c.parentElement.getBoundingClientRect();
        const w = Math.max(100, Math.floor(rect.width));
        const h = Math.max(80, Math.floor(rect.height));
        if (c.width !== Math.floor(w * dpr) || c.height !== Math.floor(h * dpr)) {
          c.width = Math.floor(w * dpr);
          c.height = Math.floor(h * dpr);
        }
      }
      this.render();
      this._emitSelection();
    }

    // ---------- Cross-timeframe master timeline coordinate helpers ----------
    _dtPerBar() {
      const map = { min5: 1, min15: 3, min30: 6, min60: 12, day: 48, week: 240, month: 1008 };
      return map[this.period] || 48;
    }

    _barTStart(b) {
      return ((b.dayStartIdx ?? b.dayIdx ?? b.idx ?? 0) * 48) + (b.sub5Start ?? 1);
    }

    _barTEnd(b) {
      return ((b.dayEndIdx ?? b.dayIdx ?? b.idx ?? 0) * 48) + (b.sub5End ?? 48);
    }

    _tToX(t) {
      const len = this.bars.length;
      if (!len) return 0;
      const dt = this._dtPerBar();
      const firstStart = this._barTStart(this.bars[0]);
      const lastEnd = this._barTEnd(this.bars[len - 1]);

      if (t < firstStart) {
        return this._barIdxToX(0) - ((firstStart - t) / dt) * this.plot.stepX;
      }
      if (t > lastEnd) {
        return this._barIdxToX(len - 1) + ((t - lastEnd) / dt) * this.plot.stepX;
      }

      // Binary search for bar containing or just preceding t
      let lo = 0, hi = len - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const b = this.bars[mid];
        const ts = this._barTStart(b);
        const te = this._barTEnd(b);
        if (t >= ts && t <= te) {
          return this._barIdxToX(mid);
        }
        if (t < ts) hi = mid - 1;
        else lo = mid + 1;
      }

      // Falls in a calendar gap between bars[hi] and bars[lo]
      const i0 = Math.max(0, Math.min(len - 1, hi));
      const i1 = Math.max(0, Math.min(len - 1, lo));
      if (i0 === i1) return this._barIdxToX(i0);
      const t0 = this._barTEnd(this.bars[i0]);
      const t1 = this._barTStart(this.bars[i1]);
      const frac = t1 > t0 ? (t - t0) / (t1 - t0) : 0.5;
      return this._barIdxToX(i0) + frac * (this._barIdxToX(i1) - this._barIdxToX(i0));
    }

    _xToT(x) {
      const len = this.bars.length;
      if (!len || this.plot.stepX <= 0) return 0;
      const dt = this._dtPerBar();
      const continuousIdx = x / this.plot.stepX + this.plot.start - 0.5;
      if (continuousIdx <= 0) {
        return this._barTEnd(this.bars[0]) + continuousIdx * dt;
      }
      if (continuousIdx >= len - 1) {
        return this._barTEnd(this.bars[len - 1]) + (continuousIdx - (len - 1)) * dt;
      }
      const idx = Math.round(continuousIdx);
      return this._barTEnd(this.bars[Math.max(0, Math.min(len - 1, idx))]);
    }

    _snapPoint(x, y) {
      const rawT = this._xToT(x);
      const rawPrice = this._yToPrice(y);
      const idx = this._xToBarIdx(x);

      if (this.magnetEnabled && idx >= 0 && idx < this.bars.length) {
        const b = this.bars[idx];
        const cands = [
          ['高', b.high],
          ['低', b.low],
          ['开', b.open],
          ['收', b.close]
        ];
        let best = null;
        let bestDist = 16; // 16px magnetic snap radius
        for (const [label, val] of cands) {
          const d = Math.abs(this._priceToY(val) - y);
          if (d < bestDist) {
            bestDist = d;
            best = { label, val };
          }
        }
        if (best) {
          return {
            t: this._barTEnd(b),
            price: best.val,
            x: this._barIdxToX(idx),
            y: this._priceToY(best.val),
            snapped: true,
            snapLabel: `吸·${best.label} ${fmtPrice(best.val)}`
          };
        }
      }

      return {
        t: rawT,
        price: rawPrice,
        x,
        y,
        snapped: false,
        snapLabel: null
      };
    }

    _isHorizontalLockTool(type) {
      return type === 'tline' || type === 'ray';
    }

    _resolveDrawPoint(x, y, anchorPt = null, shiftAlign = false) {
      if (shiftAlign && anchorPt) {
        const t = this._xToT(x);
        const price = anchorPt.price;
        return {
          t,
          price,
          x: this._tToX(t),
          y: this._priceToY(price),
          snapped: true,
          snapLabel: `水平 ${fmtPrice(price)}`
        };
      }
      return this._snapPoint(x, y);
    }

    // ---------- Hit Testing & Floating Toolbar Placement ----------
    _distToSegment(px, py, x1, y1, x2, y2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-4) return Math.hypot(px - x1, py - y1);
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    }

    _computeRayEnd(x1, y1, x2, y2, plotW, plotH) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (Math.hypot(dx, dy) < 1e-3) return { ex: x2, ey: y2 };
      const scale = (Math.max(plotW, plotH) * 4) / Math.hypot(dx, dy);
      return { ex: x1 + dx * scale, ey: y1 + dy * scale };
    }

    _hitTestDrawing(x, y) {
      const { w: plotW, h: ch } = this.plot;
      const py = p => this._priceToY(p);
      const tx = t => this._tToX(t);

      // 1. Check handles of currently selected drawing first
      const sel = this.getSelectedDrawing();
      if (sel && !sel.locked) {
        if (sel.type === 'hline') {
          const hy = py(sel.points[0].price);
          if (Math.abs(y - hy) <= 9) {
            return { drawing: sel, part: 'body', handleIdx: 0 };
          }
        } else {
          for (let h = 0; h < sel.points.length; h++) {
            const hx = tx(sel.points[h].t);
            const hy = py(sel.points[h].price);
            if (Math.hypot(x - hx, y - hy) <= 10) {
              return { drawing: sel, part: 'handle', handleIdx: h };
            }
          }
        }
      }

      // 2. Check all drawings topmost first
      for (let i = this.drawings.length - 1; i >= 0; i--) {
        const d = this.drawings[i];
        if (d.type === 'hline') {
          if (Math.abs(y - py(d.points[0].price)) <= 8) {
            return { drawing: d, part: 'body', handleIdx: 0 };
          }
        } else if (d.type === 'tline' && d.points.length >= 2) {
          const x1 = tx(d.points[0].t), y1 = py(d.points[0].price);
          const x2 = tx(d.points[1].t), y2 = py(d.points[1].price);
          if (Math.hypot(x - x1, y - y1) <= 9) return { drawing: d, part: 'handle', handleIdx: 0 };
          if (Math.hypot(x - x2, y - y2) <= 9) return { drawing: d, part: 'handle', handleIdx: 1 };
          if (this._distToSegment(x, y, x1, y1, x2, y2) <= 8) {
            return { drawing: d, part: 'body', handleIdx: -1 };
          }
        } else if (d.type === 'ray' && d.points.length >= 2) {
          const x1 = tx(d.points[0].t), y1 = py(d.points[0].price);
          const x2 = tx(d.points[1].t), y2 = py(d.points[1].price);
          if (Math.hypot(x - x1, y - y1) <= 9) return { drawing: d, part: 'handle', handleIdx: 0 };
          if (Math.hypot(x - x2, y - y2) <= 9) return { drawing: d, part: 'handle', handleIdx: 1 };
          const { ex, ey } = this._computeRayEnd(x1, y1, x2, y2, plotW, ch);
          if (this._distToSegment(x, y, x1, y1, ex, ey) <= 8) {
            return { drawing: d, part: 'body', handleIdx: -1 };
          }
        } else if (d.type === 'measure' && d.points.length >= 2) {
          const [p1, p2] = d.points;
          const x1 = tx(p1.t), y1 = py(p1.price);
          const x2 = tx(p2.t), y2 = py(p2.price);
          if (Math.hypot(x - x1, y - y1) <= 10) return { drawing: d, part: 'handle', handleIdx: 0 };
          if (Math.hypot(x - x2, y - y2) <= 10) return { drawing: d, part: 'handle', handleIdx: 1 };

          const leftX = Math.min(x1, x2);
          const rightX = Math.max(Math.max(x1, x2), leftX + 24);
          const boxLow = Math.min(p1.price, p2.price);
          const boxHigh = Math.max(p1.price, p2.price);
          const delta = boxHigh - boxLow;
          const topY = py(boxHigh + 2 * delta);
          const botY = py(boxLow);
          if (x >= leftX - 6 && x <= rightX + 6 && y >= Math.min(topY, botY) - 8 && y <= Math.max(topY, botY) + 8) {
            return { drawing: d, part: 'body', handleIdx: -1 };
          }
        }
      }
      return null;
    }

    _emitSelection() {
      const d = this.getSelectedDrawing();
      if (!d || !this.bars.length) {
        window.dispatchEvent(new CustomEvent('chart-selection-change', { detail: null }));
        return;
      }

      const py = p => this._priceToY(p);
      const tx = t => this._tToX(t);
      let ax = this.plot.w * 0.5;
      let ay = 40;

      if (d.type === 'hline') {
        ax = this.plot.w * 0.45;
        ay = py(d.points[0].price);
      } else if (d.type === 'measure' && d.points.length >= 2) {
        const xs = d.points.map(p => tx(p.t));
        const boxLow = Math.min(d.points[0].price, d.points[1].price);
        const boxHigh = Math.max(d.points[0].price, d.points[1].price);
        ax = (xs[0] + xs[1]) / 2;
        ay = py(boxHigh + 2 * (boxHigh - boxLow));
      } else if (d.points.length >= 2) {
        const xs = d.points.map(p => tx(p.t));
        const ys = d.points.map(p => py(p.price));
        ax = xs.reduce((a, b) => a + b, 0) / xs.length;
        ay = Math.min(...ys);
      }

      window.dispatchEvent(new CustomEvent('chart-selection-change', {
        detail: {
          drawing: d,
          x: Math.max(12, Math.min(this.plot.w - 12, ax)),
          y: Math.max(12, Math.min(this.plot.h - 44, ay)),
          plotW: this.plot.w,
          plotH: this.plot.h
        }
      }));
    }

    _xToBarIdx(x) {
      const { start, end, stepX } = this.plot;
      if (end <= start || stepX <= 0) return -1;
      const rel = Math.floor(x / stepX);
      return Math.max(start, Math.min(end - 1, start + rel));
    }

    _barIdxToX(idx) {
      return (idx - this.plot.start + 0.5) * this.plot.stepX;
    }

    _yToPrice(y) {
      const { h, minP, maxP } = this.plot;
      const innerH = h - MAIN_PAD_TOP - MAIN_PAD_BOT;
      if (innerH <= 0) return minP;
      const ratio = 1 - (y - MAIN_PAD_TOP) / innerH;
      return minP + ratio * (maxP - minP);
    }

    _priceToY(p) {
      const { h, minP, maxP } = this.plot;
      const innerH = h - MAIN_PAD_TOP - MAIN_PAD_BOT;
      if (maxP <= minP) return MAIN_PAD_TOP + innerH / 2;
      return MAIN_PAD_TOP + ((maxP - p) / (maxP - minP)) * innerH;
    }

    _emitHover(idx) {
      if (!this.onHoverBar || !this.bars.length) return;
      const safeIdx = Math.max(0, Math.min(this.bars.length - 1, idx));
      this.onHoverBar(safeIdx, this.bars[safeIdx], this.ind);
    }

    _bindEvents() {
      const syncShiftVisual = () => {
        if (!this.bars.length) return;
        if (this.dragDrawing && this.dragDrawing.part === 'handle') {
          const dd = this.dragDrawing;
          const d = dd.drawing;
          if (this._isHorizontalLockTool(d.type) && d.points.length >= 2) {
            const anchorPt = d.points[dd.handleIdx === 0 ? 1 : 0];
            const snap = this._resolveDrawPoint(dd.lastX, dd.lastY, anchorPt, this.shiftPressed);
            d.points[dd.handleIdx] = { t: snap.t, price: snap.price };
            this.snapPreview = snap.snapped ? { x: snap.x, y: snap.y, label: snap.snapLabel } : null;
            this.render();
            this._emitSelection();
          }
          return;
        }
        if (this._isHorizontalLockTool(this.drawMode) && this.pendingPoints.length > 0 && this.mouse.inside && this.mouse.canvas === 'main') {
          const snap = this._resolveDrawPoint(this.mouse.x, this.mouse.y, this.pendingPoints[0], this.shiftPressed);
          this.snapPreview = snap.snapped ? { x: snap.x, y: snap.y, label: snap.snapLabel } : null;
          this.render();
        }
      };

      const handleMove = (canvasName, e) => {
        if (!this.bars.length) return;
        this.shiftPressed = !!e.shiftKey;
        const canvas = canvasName === 'main' ? this.mainCanvas : this.subCanvas;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        // 1. Dragging a selected drawing or handle
        if (this.dragDrawing && canvasName === 'main') {
          const dd = this.dragDrawing;
          const d = dd.drawing;
          dd.lastX = x;
          dd.lastY = y;

          if (d.type === 'hline') {
            const snap = this._snapPoint(x, y);
            d.points[0].price = snap.price;
            this.snapPreview = snap.snapped ? { x: snap.x, y: snap.y, label: snap.snapLabel } : null;
          } else if (dd.part === 'handle') {
            const canShiftLock = this._isHorizontalLockTool(d.type) && d.points.length >= 2;
            const anchorPt = canShiftLock ? d.points[dd.handleIdx === 0 ? 1 : 0] : null;
            const snap = this._resolveDrawPoint(x, y, anchorPt, canShiftLock && this.shiftPressed);
            d.points[dd.handleIdx] = { t: snap.t, price: snap.price };
            this.snapPreview = snap.snapped ? { x: snap.x, y: snap.y, label: snap.snapLabel } : null;
          } else {
            // Drag whole drawing (supports smooth vertical up/down move + optional horizontal shift)
            const curPrice = this._yToPrice(y);
            let dPrice = curPrice - dd.origStartPrice;
            const dxPx = x - dd.startX;
            const dT = Math.abs(dxPx) < 10 ? 0 : (this._xToT(x) - dd.origStartT);

            // Magnetic snap on anchor 0 when moving vertically/freely
            this.snapPreview = null;
            if (this.magnetEnabled) {
              const p0TargetT = dd.origPoints[0].t + dT;
              const p0TargetPrice = dd.origPoints[0].price + dPrice;
              const p0X = this._tToX(p0TargetT);
              const p0Y = this._priceToY(p0TargetPrice);
              const snap0 = this._snapPoint(p0X, p0Y);
              if (snap0.snapped) {
                dPrice = snap0.price - dd.origPoints[0].price;
                this.snapPreview = { x: snap0.x, y: snap0.y, label: snap0.snapLabel };
              }
            }

            d.points = dd.origPoints.map(pt => ({
              t: pt.t + dT,
              price: Math.max(0.01, pt.price + dPrice)
            }));
          }

          this.render();
          this._emitSelection();
          return;
        }

        // 1b. Shift + Left-drag ruler measurement
        if (this.shiftRuler && this.shiftRuler.active && canvasName === 'main') {
          this.shiftRuler.endIdx = this._xToBarIdx(x);
          this.shiftRuler.endPrice = this._yToPrice(y);
          this.render();
          return;
        }

        // 1c. Right-click drag range statistics
        if (this.rangeStats && this.rangeStats.active && canvasName === 'main') {
          this.rangeStats.endIdx = this._xToBarIdx(x);
          this.render();
          return;
        }

        // 2. Panning chart canvas
        if (this.dragging && canvasName === 'main') {
          const dx = x - this.dragStartX;
          const dy = y - this.dragStartY;
          if (Math.hypot(dx, dy) >= 4) this.dragMoved = true;
          const barDelta = Math.round(dx / Math.max(2, this.plot.stepX));
          const maxOff = Math.max(0, this.bars.length - Math.min(this.visibleCount, this.bars.length));
          this.rightOffset = Math.max(0, Math.min(maxOff, this.dragStartOffset + barDelta));
          this.render();
          this._emitSelection();
          return;
        }

        const idx = this._xToBarIdx(x);
        this.mouse = { inside: x >= 0 && x <= this.plot.w, x, y, canvas: canvasName, barIdx: idx };

        // 3. Snap preview while drawing + cursor affordance over existing drawings
        if (canvasName === 'main' && this.mouse.inside) {
          if (this.drawMode) {
            const isLineTool = this._isHorizontalLockTool(this.drawMode);
            const anchorPt = isLineTool && this.pendingPoints.length > 0 ? this.pendingPoints[0] : null;
            const snap = this._resolveDrawPoint(x, y, anchorPt, isLineTool && this.shiftPressed);
            this.snapPreview = snap.snapped ? { x: snap.x, y: snap.y, label: snap.snapLabel } : null;
            this.mainCanvas.style.cursor = 'crosshair';
          } else {
            this.snapPreview = null;
            const hit = this._hitTestDrawing(x, y);
            if (!hit) {
              this.mainCanvas.style.cursor = 'crosshair';
            } else if (hit.drawing.locked) {
              this.mainCanvas.style.cursor = 'pointer';
            } else if (hit.drawing.type === 'hline') {
              this.mainCanvas.style.cursor = 'ns-resize';
            } else if (hit.part === 'handle') {
              this.mainCanvas.style.cursor = 'grab';
            } else {
              this.mainCanvas.style.cursor = 'move';
            }
          }
        } else {
          this.snapPreview = null;
        }

        this.render();
        if (idx >= 0) this._emitHover(idx);
      };

      const handleLeave = () => {
        if (!this.dragDrawing) {
          this.dragging = false;
          this.mouse.inside = false;
          this.snapPreview = null;
          this.render();
          if (this.bars.length) this._emitHover(this.bars.length - 1);
        }
      };

      this.mainCanvas.addEventListener('mousemove', e => handleMove('main', e));
      this.subCanvas.addEventListener('mousemove', e => handleMove('sub', e));
      this.mainCanvas.addEventListener('mouseleave', handleLeave);
      this.subCanvas.addEventListener('mouseleave', handleLeave);

      this.mainCanvas.addEventListener('contextmenu', e => {
        e.preventDefault();
      });

      this.mainCanvas.addEventListener('mousedown', e => {
        if (!this.bars.length) return;
        const rect = this.mainCanvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if (x > this.plot.w) return;

        // Right mouse button: start 区间统计 (Range Statistics)
        if (e.button === 2) {
          const idx = this._xToBarIdx(x);
          this.shiftRuler = null;
          this.rangeStats = { startIdx: idx, endIdx: idx, active: true };
          this.render();
          return;
        }

        if (e.button !== 0) return;

        // Clear any existing range stats or ruler on new left click
        if (this.rangeStats || this.shiftRuler) {
          this.rangeStats = null;
          this.shiftRuler = null;
        }

        // Shift + Left mouse: start 测距 (Ruler)
        if (e.shiftKey && !this.drawMode) {
          const idx = this._xToBarIdx(x);
          const p = this._yToPrice(y);
          this.shiftRuler = { startIdx: idx, startPrice: p, endIdx: idx, endPrice: p, active: true };
          this.render();
          return;
        }

        // 1. Active drawing tool placement
        if (this.drawMode) {
          this.shiftPressed = !!e.shiftKey;
          const isLineTool = this._isHorizontalLockTool(this.drawMode);
          const anchorPt = isLineTool && this.pendingPoints.length > 0 ? this.pendingPoints[0] : null;
          const snap = this._resolveDrawPoint(x, y, anchorPt, isLineTool && this.shiftPressed);
          const pt = { t: snap.t, price: snap.price };

          if (this.drawMode === 'hline') {
            const created = {
              id: `d_${this._drawIdSeq++}`,
              type: 'hline',
              points: [pt],
              color: '#3ca8dc',
              lineWidth: 1.5,
              dashed: true,
              locked: false
            };
            this.drawings.push(created);
            this.selectedDrawingId = created.id;
            this.drawMode = null;
            this.pendingPoints = [];
            this.snapPreview = null;
            window.dispatchEvent(new CustomEvent('chart-drawmode-change', { detail: null }));
            window.dispatchEvent(new CustomEvent('chart-drawings-changed'));
            this._emitSelection();
            this.render();
            return;
          }

          this.pendingPoints.push(pt);
          const needed = 2;
          if (this.pendingPoints.length >= needed) {
            const created = {
              id: `d_${this._drawIdSeq++}`,
              type: this.drawMode,
              points: this.pendingPoints.slice(0, needed),
              color: this.drawMode === 'measure' ? '#e6b422' : '#3ca8dc',
              lineWidth: 1.5,
              dashed: false,
              locked: false
            };
            this.drawings.push(created);
            this.selectedDrawingId = created.id;
            this.drawMode = null;
            this.pendingPoints = [];
            this.snapPreview = null;
            window.dispatchEvent(new CustomEvent('chart-drawmode-change', { detail: null }));
            window.dispatchEvent(new CustomEvent('chart-drawings-changed'));
            this._emitSelection();
          } else {
            window.dispatchEvent(new CustomEvent('chart-draw-step', {
              detail: { mode: this.drawMode, step: this.pendingPoints.length, needed }
            }));
          }
          this.render();
          return;
        }

        // 2. Click / drag existing drawing
        const hit = this._hitTestDrawing(x, y);
        if (hit) {
          this.selectedDrawingId = hit.drawing.id;
          if (!hit.drawing.locked) {
            this.dragDrawing = {
              drawing: hit.drawing,
              part: hit.part,
              handleIdx: hit.handleIdx,
              startX: x,
              startY: y,
              lastX: x,
              lastY: y,
              origPoints: hit.drawing.points.map(p => ({ t: p.t, price: p.price })),
              origStartPrice: this._yToPrice(y),
              origStartT: this._xToT(x)
            };
          }
          this._emitSelection();
          this.render();
          return;
        }

        // 3. Clicked empty space -> deselect & prepare pan / click-toggle-crosshair
        if (this.selectedDrawingId) {
          this.selectedDrawingId = null;
          this._emitSelection();
          this.render();
        }
        this.dragging = true;
        this.dragStartX = x;
        this.dragStartY = y;
        this.dragMoved = false;
        this.dragStartOffset = this.rightOffset;
      });

      window.addEventListener('mouseup', () => {
        if (this.dragging) {
          const wasClick = !this.dragMoved;
          this.dragging = false;
          if (wasClick && this.opts.clickToggleCrosshair && !this.drawMode) {
            this.crosshairVisible = !this.crosshairVisible;
            this.render();
          }
        }
        if (this.shiftRuler && this.shiftRuler.active) {
          this.shiftRuler.active = false;
          if (this.shiftRuler.startIdx === this.shiftRuler.endIdx && Math.abs(this.shiftRuler.startPrice - this.shiftRuler.endPrice) < 1e-4) {
            this.shiftRuler = null;
          }
          this.render();
        }
        if (this.rangeStats && this.rangeStats.active) {
          this.rangeStats.active = false;
          if (this.rangeStats.startIdx === this.rangeStats.endIdx) {
            this.rangeStats = null;
          }
          this.render();
        }
        if (this.dragDrawing) {
          this.dragDrawing = null;
          this.snapPreview = null;
          this.render();
          this._emitSelection();
          window.dispatchEvent(new CustomEvent('chart-drawings-changed'));
        }
      });

      const onWheel = e => {
        if (!this.bars.length) return;
        e.preventDefault();
        if (e.deltaY < 0) this.zoomIn();
        else this.zoomOut();
      };
      this.mainCanvas.addEventListener('wheel', onWheel, { passive: false });
      this.subCanvas.addEventListener('wheel', onWheel, { passive: false });

      window.addEventListener('keydown', e => {
        if (e.key === 'Shift' && !this.shiftPressed) {
          this.shiftPressed = true;
          syncShiftVisual();
        }
      });
      window.addEventListener('keyup', e => {
        if (e.key === 'Shift' && this.shiftPressed) {
          this.shiftPressed = false;
          syncShiftVisual();
        }
      });
      window.addEventListener('blur', () => {
        if (this.shiftPressed) {
          this.shiftPressed = false;
          syncShiftVisual();
        }
      });
    }

    render() {
      const colors = getThemeColors(this.opts);
      this._renderMain(colors);
      this._renderSub(colors);
    }

    _renderMain(C) {
      const dpr = window.devicePixelRatio || 1;
      const ctx = this.mainCtx;
      const cw = this.mainCanvas.width / dpr;
      const ch = this.mainCanvas.height / dpr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, cw, ch);

      const plotW = Math.max(60, cw - RIGHT_AXIS_W);
      const innerH = Math.max(40, ch - MAIN_PAD_TOP - MAIN_PAD_BOT);

      // Right axis vertical divider
      ctx.strokeStyle = C.axisLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.floor(plotW) + 0.5, 0);
      ctx.lineTo(Math.floor(plotW) + 0.5, ch);
      ctx.stroke();

      if (!this.bars.length || !this.ind) {
        ctx.restore();
        return;
      }

      const len = this.bars.length;
      const vis = Math.max(16, this.visibleCount);
      let start, end;
      if (len <= vis) {
        start = 0;
        end = len;
      } else {
        end = Math.max(vis, len - this.rightOffset);
        start = Math.max(0, end - vis);
      }
      const count = end - start;
      const stepX = plotW / vis;
      // Proportional Tonghuashun candle width (~78% body, ~22% gap at every zoom level, no 18px cap!)
      let candleW = stepX <= 2.2 ? 1 : Math.max(1, Math.min(Math.floor(stepX) - 2, Math.floor(stepX * 0.78)));
      if (candleW > 2 && candleW % 2 === 0) candleW -= 1; // odd width so 1px wick sits dead-center!

      // Compute Y range across visible candles + active overlays
      let minP = Infinity;
      let maxP = -Infinity;
      for (let i = start; i < end; i++) {
        const b = this.bars[i];
        if (b.low < minP) minP = b.low;
        if (b.high > maxP) maxP = b.high;
        if (this.opts.boll && this.ind.boll.upper[i] !== null) {
          if (this.ind.boll.upper[i] > maxP) maxP = this.ind.boll.upper[i];
          if (this.ind.boll.lower[i] < minP) minP = this.ind.boll.lower[i];
        }
      }
      if (this.costPrice && this.costPrice > 0) {
        if (this.costPrice > maxP * 0.85 && this.costPrice < maxP * 1.15) maxP = Math.max(maxP, this.costPrice);
        if (this.costPrice < minP * 1.15 && this.costPrice > minP * 0.85) minP = Math.min(minP, this.costPrice);
      }

      const pad = Math.max(0.05, (maxP - minP) * 0.08);
      minP = Math.max(0.01, minP - pad);
      maxP = maxP + pad;

      this.plot = { w: plotW, h: ch, start, end, minP, maxP, stepX };
      const py = p => this._priceToY(p);
      const px = i => this._barIdxToX(i);

      // Horizontal price grid + subtle Tonghuashun red-tinted right price labels
      const gridRows = 5;
      ctx.font = '11px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let r = 0; r <= gridRows; r++) {
        const p = minP + ((maxP - minP) * r) / gridRows;
        const y = Math.floor(py(p)) + 0.5;
        ctx.strokeStyle = C.grid;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = C.axisUp;
        ctx.fillText(fmtPrice(p), plotW + 5, y);
      }

      // Vertical grid + X-axis labels
      const xStep = Math.max(1, Math.ceil(count / 6));
      const isIntraday = ['min60', 'min30', 'min15', 'min5'].includes(this.period);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let i = start; i < end; i += xStep) {
        const x = Math.floor(px(i)) + 0.5;
        ctx.strokeStyle = C.grid;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(x, MAIN_PAD_TOP);
        ctx.lineTo(x, ch - MAIN_PAD_BOT);
        ctx.stroke();
        ctx.setLineDash([]);

        const b = this.bars[i];
        let lbl;
        if (b && b.date) {
          lbl = isIntraday ? b.date.slice(5) : b.date.slice(2);
        } else if (this.revealedDates && this.revealedDates[i]) {
          lbl = this.revealedDates[i].slice(2);
        } else if (isIntraday && b && b.clock) {
          lbl = `D${(b.dayIdx ?? i) + 1} ${b.clock}`;
        } else {
          lbl = `#${i + 1}`;
        }
        ctx.fillStyle = C.axisText;
        ctx.fillText(lbl, x, ch - MAIN_PAD_BOT + 5);
      }

      // Clip drawing to plot area
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotW, ch - MAIN_PAD_BOT);
      ctx.clip();

      // 1. Gaps (Exact Tonghuashun unfilled matte-grey band + price range label underneath)
      if (this.opts.gap) {
        ctx.font = '10.5px Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        for (const g of this.ind.gaps) {
          if (g.endIdx < start || g.startIdx >= end) continue;
          const x1 = Math.max(0, px(Math.max(start, g.startIdx)));
          const x2 = plotW;
          const yTop = py(g.top);
          const yBot = py(g.bottom);
          const hBand = Math.max(2, yBot - yTop);
          ctx.fillStyle = C.gapFill;
          ctx.fillRect(x1, yTop, Math.max(2, x2 - x1), hBand);

          // Price range text right under the left start edge (e.g. 0.639-0.641)
          if (yBot + 14 < ch - MAIN_PAD_BOT) {
            ctx.fillStyle = C.gapText;
            ctx.fillText(`${fmtPrice(g.bottom)}-${fmtPrice(g.top)}`, x1, yBot + 3);
          }
        }
      }

      // 2. BOLL
      if (this.opts.boll) {
        this._drawLine(ctx, this.ind.boll.upper, start, end, px, py, C.boll, 1, [3, 2]);
        this._drawLine(ctx, this.ind.boll.mid, start, end, px, py, '#9aa8bd', 1, [2, 2]);
        this._drawLine(ctx, this.ind.boll.lower, start, end, px, py, C.boll, 1, [3, 2]);
      }

      // 3. Candles (Tonghuashun 远航版 solid coral-red bullish & solid emerald-green bearish)
      let visHighIdx = start;
      let visLowIdx = start;
      for (let i = start; i < end; i++) {
        const b = this.bars[i];
        if (b.high > this.bars[visHighIdx].high) visHighIdx = i;
        if (b.low < this.bars[visLowIdx].low) visLowIdx = i;

        const sig = this.ind.signals[i];
        const x = px(i);
        const isUp = b.close >= b.open;
        let col = isUp ? C.up : C.down;

        // 日K变色：涨停黄 / 跌停紫 / 炸板粉 / 翘板淡紫（实心整根变色，完全对齐同花顺设置）
        if (this.opts.limit && this.period === 'day' && sig && sig.limit) {
          if (sig.limit === 'up' && this.opts.limitUpColorOn) col = C.limitUp;
          else if (sig.limit === 'down' && this.opts.limitDownColorOn) col = C.limitDown;
          else if (sig.limit === 'brokenUp' && this.opts.brokenUpColorOn) col = C.brokenUp;
          else if (sig.limit === 'priedDown' && this.opts.priedDownColorOn) col = C.priedDown;
        }

        const yH = py(b.high);
        const yL = py(b.low);
        const yO = py(b.open);
        const yC = py(b.close);
        const bodyTop = Math.min(yO, yC);
        const bodyH = Math.max(1, Math.abs(yC - yO));

        // Wick
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        const wx = Math.floor(x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(wx, yH);
        ctx.lineTo(wx, yL);
        ctx.stroke();

        // Solid filled body (exact Tonghuashun style, dead-center on wick wx)
        const bw = Math.max(1, candleW);
        const bx = Math.floor(x) - Math.floor(bw / 2);
        ctx.fillStyle = col;
        ctx.fillRect(bx, bodyTop, bw, bodyH);
      }

      // Visible High / Low callout arrows (exact Tonghuashun ← 1.517 style)
      if (end - start >= 3) {
        ctx.font = '10.5px Consolas, monospace';
        ctx.fillStyle = C.axisText;
        ctx.textBaseline = 'middle';

        const hb = this.bars[visHighIdx];
        const hx = px(visHighIdx);
        const hy = Math.max(MAIN_PAD_TOP + 6, py(hb.high));
        if (hx > plotW * 0.72) {
          ctx.textAlign = 'right';
          ctx.fillText(`${fmtPrice(hb.high)} →`, hx - 3, hy);
        } else {
          ctx.textAlign = 'left';
          ctx.fillText(`← ${fmtPrice(hb.high)}`, hx + 3, hy);
        }

        const lb = this.bars[visLowIdx];
        const lx = px(visLowIdx);
        const ly = Math.min(ch - MAIN_PAD_BOT - 6, py(lb.low));
        if (lx > plotW * 0.72) {
          ctx.textAlign = 'right';
          ctx.fillText(`${fmtPrice(lb.low)} →`, lx - 3, ly);
        } else {
          ctx.textAlign = 'left';
          ctx.fillText(`← ${fmtPrice(lb.low)}`, lx + 3, ly);
        }
      }

      // 4. Moving Averages (dynamic customizable MA periods)
      if (Array.isArray(this.opts.maList)) {
        this._ensureCustomMa();
        for (const item of this.opts.maList) {
          if (!item || !item.enabled) continue;
          const p = Math.floor(Number(item.period));
          const series = this.ind.customMa && this.ind.customMa[p];
          if (series) {
            this._drawLine(ctx, series, start, end, px, py, resolveMaColor(item.color, C.isLight), 1.1);
          }
        }
      } else {
        if (this.opts.ma5) this._drawLine(ctx, this.ind.ma5, start, end, px, py, C.ma5, 1.1);
        if (this.opts.ma10) this._drawLine(ctx, this.ind.ma10, start, end, px, py, C.ma10, 1.1);
        if (this.opts.ma20) this._drawLine(ctx, this.ind.ma20, start, end, px, py, C.ma20, 1.1);
        if (this.opts.ma60) this._drawLine(ctx, this.ind.ma60, start, end, px, py, C.ma60, 1.1);
      }

      // 5. User Trades (B / S markers on chart)
      for (const tr of this.trades) {
        if (tr.barIdx < start || tr.barIdx >= end) continue;
        const b = this.bars[tr.barIdx];
        if (!b) continue;
        const x = px(tr.barIdx);
        if (tr.side === 'buy') {
          this._drawBadge(ctx, x, Math.min(ch - MAIN_PAD_BOT - 10, py(b.low) + 18), 'B', '#e1251b', '#ffffff');
        } else {
          this._drawBadge(ctx, x, Math.max(MAIN_PAD_TOP + 10, py(b.high) - 18), 'S', '#1677ff', '#ffffff');
        }
      }

      // 8. Cost Price Dashed Line
      if (this.costPrice && this.costPrice > 0) {
        const cy = Math.floor(py(this.costPrice)) + 0.5;
        if (cy >= MAIN_PAD_TOP && cy <= ch - MAIN_PAD_BOT) {
          ctx.strokeStyle = C.costLine;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(0, cy);
          ctx.lineTo(plotW, cy);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 7. Unified Cross-Timeframe Drawings (hline, tline, ray, measure)
      const tx = t => this._tToX(t);
      for (const d of this.drawings) {
        const isSel = d.id === this.selectedDrawingId;
        this._renderDrawingObject(ctx, d, isSel, tx, py, plotW, ch, C);
      }

      // Live preview while placing points
      if (this.drawMode && this.mouse.inside && this.mouse.canvas === 'main') {
        const isLineTool = this._isHorizontalLockTool(this.drawMode);
        const anchorPt = isLineTool && this.pendingPoints.length > 0 ? this.pendingPoints[0] : null;
        const snap = this._resolveDrawPoint(this.mouse.x, this.mouse.y, anchorPt, isLineTool && this.shiftPressed);
        const curPt = { t: snap.t, price: snap.price };
        if (this.drawMode === 'hline') {
          this._renderDrawingObject(ctx, {
            type: 'hline', points: [curPt], color: '#3ca8dc', lineWidth: 1.2, dashed: true
          }, false, tx, py, plotW, ch, C);
        } else if (this.pendingPoints.length > 0) {
          const previewPts = [...this.pendingPoints, curPt];
          this._renderDrawingObject(ctx, {
            type: this.drawMode,
            points: previewPts,
            color: this.drawMode === 'measure' ? '#e6b422' : '#3ca8dc',
            lineWidth: 1.4,
            dashed: true
          }, true, tx, py, plotW, ch, C);
        }
      }

      // Magnetic snap highlight ring & label
      if (this.snapPreview) {
        const { x: sx, y: sy, label } = this.snapPreview;
        ctx.save();
        ctx.strokeStyle = '#e6b422';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#e6b422';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
        ctx.fill();

        if (label) {
          ctx.font = '10px Consolas, Microsoft YaHei, monospace';
          const tw = ctx.measureText(label).width + 8;
          const lx = Math.min(plotW - tw - 4, sx + 9);
          const ly = Math.max(MAIN_PAD_TOP + 2, sy - 18);
          ctx.fillStyle = 'rgba(26, 27, 30, 0.92)';
          ctx.strokeStyle = '#e6b422';
          ctx.lineWidth = 0.8;
          ctx.fillRect(lx, ly, tw, 15);
          ctx.strokeRect(lx, ly, tw, 15);
          ctx.fillStyle = '#e6b422';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, lx + 4, ly + 7.5);
        }
        ctx.restore();
      }

      // 8. Shift + Left-drag Ruler (测距) & Right-click Range Statistics (区间统计)
      if (this.shiftRuler) {
        const sr = this.shiftRuler;
        const rx1 = px(sr.startIdx), ry1 = py(sr.startPrice);
        const rx2 = px(sr.endIdx), ry2 = py(sr.endPrice);
        const diff = sr.endPrice - sr.startPrice;
        const pct = sr.startPrice > 0 ? (diff / sr.startPrice) * 100 : 0;
        const barsSpan = Math.abs(sr.endIdx - sr.startIdx) + 1;
        const isGain = diff >= 0;

        ctx.save();
        ctx.fillStyle = isGain ? 'rgba(223, 60, 60, 0.14)' : 'rgba(28, 194, 93, 0.14)';
        ctx.strokeStyle = isGain ? C.up : C.down;
        ctx.lineWidth = 1.2;
        ctx.fillRect(Math.min(rx1, rx2), Math.min(ry1, ry2), Math.abs(rx2 - rx1), Math.abs(ry2 - ry1));
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(Math.min(rx1, rx2), Math.min(ry1, ry2), Math.abs(rx2 - rx1), Math.abs(ry2 - ry1));
        ctx.setLineDash([]);

        const txt = `测距 ${diff >= 0 ? '+' : ''}${fmtPrice(diff)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${barsSpan}根`;
        ctx.font = 'bold 11px Consolas, Microsoft YaHei, monospace';
        const tw = ctx.measureText(txt).width + 14;
        const txBox = Math.max(6, Math.min(plotW - tw - 6, (rx1 + rx2) / 2 - tw / 2));
        const tyBox = Math.max(MAIN_PAD_TOP + 4, Math.min(ry1, ry2) - 24);
        ctx.fillStyle = C.crossTagBg;
        ctx.fillRect(txBox, tyBox, tw, 20);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, txBox + tw / 2, tyBox + 10);
        ctx.restore();
      }

      if (this.rangeStats) {
        const i1 = Math.max(0, Math.min(this.bars.length - 1, Math.min(this.rangeStats.startIdx, this.rangeStats.endIdx)));
        const i2 = Math.max(0, Math.min(this.bars.length - 1, Math.max(this.rangeStats.startIdx, this.rangeStats.endIdx)));
        const x1 = px(i1) - stepX * 0.45;
        const x2 = px(i2) + stepX * 0.45;

        ctx.save();
        ctx.fillStyle = 'rgba(31, 112, 198, 0.16)';
        ctx.fillRect(Math.max(0, x1), MAIN_PAD_TOP, Math.min(plotW, x2) - Math.max(0, x1), ch - MAIN_PAD_TOP - MAIN_PAD_BOT);
        ctx.strokeStyle = '#3b8ce2';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, MAIN_PAD_TOP); ctx.lineTo(x1, ch - MAIN_PAD_BOT);
        ctx.moveTo(x2, MAIN_PAD_TOP); ctx.lineTo(x2, ch - MAIN_PAD_BOT);
        ctx.stroke();

        // Compute range stats
        let hi = -Infinity, lo = Infinity, sumVol = 0, sumAmt = 0, sumTurn = 0;
        for (let k = i1; k <= i2; k++) {
          const bk = this.bars[k];
          if (bk.high > hi) hi = bk.high;
          if (bk.low < lo) lo = bk.low;
          sumVol += bk.vol;
          sumAmt += bk.amount;
          sumTurn += bk.turnover || 0;
        }
        const baseClose = i1 > 0 ? this.bars[i1 - 1].close : this.bars[i1].open;
        const endClose = this.bars[i2].close;
        const chgPct = baseClose > 0 ? ((endClose - baseClose) / baseClose) * 100 : 0;
        const ampPct = baseClose > 0 ? ((hi - lo) / baseClose) * 100 : 0;
        const avgP = sumVol > 0 ? sumAmt / sumVol : endClose;

        const cardW = 166;
        const cardH = 148;
        const cardX = x2 + cardW + 14 < plotW ? x2 + 8 : Math.max(8, x1 - cardW - 8);
        const cardY = MAIN_PAD_TOP + 10;
        ctx.fillStyle = C.tooltipBg;
        ctx.strokeStyle = '#3b8ce2';
        ctx.lineWidth = 1;
        ctx.fillRect(cardX, cardY, cardW, cardH);
        ctx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

        const chgCol = chgPct > 0 ? C.up : chgPct < 0 ? C.down : C.flat;
        const rows = [
          ['区间统计', `共 ${i2 - i1 + 1} 根`, '#3b8ce2'],
          ['区间涨跌', `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%`, chgCol],
          ['区间振幅', `${ampPct.toFixed(2)}%`, C.flat],
          ['区间最高', fmtPrice(hi), C.up],
          ['区间最低', fmtPrice(lo), C.down],
          ['区间均价', fmtPrice(avgP), C.flat],
          ['总成交量', fmtVol(sumVol), C.cyan],
          ['总成交额', fmtAmt(sumAmt), C.cyan],
          ['累计换手', `${sumTurn.toFixed(2)}%`, C.cyan]
        ];
        ctx.font = '10.5px Consolas, Microsoft YaHei, monospace';
        ctx.textBaseline = 'middle';
        rows.forEach(([k, v, vc], rIdx) => {
          const ry = cardY + 13 + rIdx * 15;
          ctx.fillStyle = rIdx === 0 ? '#3b8ce2' : C.axisText;
          ctx.textAlign = 'left';
          ctx.fillText(k, cardX + 8, ry);
          ctx.fillStyle = vc;
          ctx.textAlign = 'right';
          ctx.fillText(v, cardX + cardW - 8, ry);
        });
        ctx.restore();
      }

      ctx.restore(); // unclip

      // Right-axis tags for horizontal drawings, cost line, latest close, and crosshair
      for (const d of this.drawings) {
        if (d.type === 'hline') {
          const p = d.points[0].price;
          const y = py(p);
          if (y >= MAIN_PAD_TOP && y <= ch - MAIN_PAD_BOT) {
            const fg = d.color === '#e6b422' || d.color === '#e6e7ea' ? '#111111' : '#ffffff';
            this._drawRightTag(ctx, plotW, y, fmtPrice(p), d.color, fg);
          }
        }
      }

      // Latest close badge
      const lastBar = this.bars[len - 1];
      if (lastBar) {
        const ly = py(lastBar.close);
        if (ly >= MAIN_PAD_TOP && ly <= ch - MAIN_PAD_BOT) {
          const lc = lastBar.close >= lastBar.open ? C.up : C.down;
          this._drawRightTag(ctx, plotW, ly, fmtPrice(lastBar.close), lc, '#ffffff');
        }
      }

      // Cost price badge (supports in-range, out-of-range clamped hint, and negative diluted cost!)
      if (this.costPrice !== null && this.costPrice !== undefined && Number.isFinite(this.costPrice)) {
        if (this.costPrice <= 0) {
          this._drawRightTag(ctx, plotW, ch - MAIN_PAD_BOT - 9, `负${fmtPrice(Math.abs(this.costPrice))}`, '#1cc25d', '#000000');
        } else {
          const cy = py(this.costPrice);
          if (cy < MAIN_PAD_TOP) {
            this._drawRightTag(ctx, plotW, MAIN_PAD_TOP + 8, `↑${fmtPrice(this.costPrice)}`, '#f0b90b', '#000000');
          } else if (cy > ch - MAIN_PAD_BOT) {
            this._drawRightTag(ctx, plotW, ch - MAIN_PAD_BOT - 9, `↓${fmtPrice(this.costPrice)}`, '#f0b90b', '#000000');
          } else {
            this._drawRightTag(ctx, plotW, cy, fmtPrice(this.costPrice), '#f0b90b', '#000000');
          }
        }
      }

      // Crosshair (respects clickToggleCrosshair visibility & tooltipMode)
      if (this.crosshairVisible && this.mouse.inside && this.mouse.barIdx >= start && this.mouse.barIdx < end) {
        const cx = Math.floor(px(this.mouse.barIdx)) + 0.5;
        ctx.strokeStyle = C.crosshair;
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, MAIN_PAD_TOP);
        ctx.lineTo(cx, ch - MAIN_PAD_BOT);
        if (this.mouse.canvas === 'main') {
          const cy = Math.floor(this.mouse.y) + 0.5;
          ctx.moveTo(0, cy);
          ctx.lineTo(plotW, cy);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        if (this.mouse.canvas === 'main') {
          const p = this._yToPrice(this.mouse.y);
          this._drawRightTag(ctx, plotW, this.mouse.y, fmtPrice(p), C.crossTagBg, C.crossTagText);
        }

        // Bottom X tag (Tonghuashun blue highlight pill)
        const hb = this.bars[this.mouse.barIdx];
        let lbl;
        if (hb && hb.date) {
          lbl = hb.date;
        } else if (this.revealedDates && this.revealedDates[this.mouse.barIdx]) {
          lbl = this.revealedDates[this.mouse.barIdx];
        } else if (['min60', 'min30', 'min15', 'min5'].includes(this.period) && hb && hb.clock) {
          lbl = `第 ${(hb.dayIdx ?? this.mouse.barIdx) + 1} 日 ${hb.clock}`;
        } else {
          lbl = `第 ${this.mouse.barIdx + 1} 根`;
        }
        ctx.font = '11px Consolas, monospace';
        const tw = ctx.measureText(lbl).width + 10;
        const bx = Math.max(2, Math.min(plotW - tw - 2, cx - tw / 2));
        ctx.fillStyle = C.crossTagBg;
        ctx.fillRect(bx, ch - MAIN_PAD_BOT + 1, tw, 18);
        ctx.fillStyle = C.crossTagText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, bx + tw / 2, ch - MAIN_PAD_BOT + 10);

        // Tonghuashun OHLC info card: docked at top-left so newest right-side candles stay unobstructed
        // (auto-flips to top-right only when cursor itself enters the top-left card bounds)
        if (hb && this.opts.tooltipMode !== 'hide') {
          const boxW = 172;
          const rowH = 18.5;
          const padX = 10;
          const padY = 9;
          const boxH = Math.round(padY * 2 + 12 * rowH + 4);
          const leftX = 8;
          const rightX = plotW - boxW - 6;
          const topY = 6;
          const cursorInTopLeft = this.mouse.canvas === 'main' && this.mouse.x <= leftX + boxW + 10 && this.mouse.y <= topY + boxH + 10;
          const boxX = cursorInTopLeft ? rightX : leftX;
          const boxY = topY;

          ctx.fillStyle = C.tooltipBg;
          ctx.strokeStyle = C.tooltipBorder;
          ctx.lineWidth = 1;
          ctx.fillRect(boxX, boxY, boxW, boxH);
          ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);

          const prevClose = this.mouse.barIdx > 0 ? this.bars[this.mouse.barIdx - 1].close : hb.open;
          const colorVsPrev = v => (v > prevClose ? C.up : v < prevClose ? C.down : C.flat);
          const cursorPrice = this.mouse.canvas === 'main' ? this._yToPrice(this.mouse.y) : hb.close;
          const pct = hb.pctChg ?? 0;
          const pCol = pct > 0 ? C.up : pct < 0 ? C.down : C.flat;
          const amp = prevClose > 0 ? ((hb.high - hb.low) / prevClose) * 100 : 0;
          const latestClose = this.bars[len - 1]?.close ?? hb.close;
          const sincePct = hb.close > 0 ? ((latestClose - hb.close) / hb.close) * 100 : 0;
          const sinceCol = sincePct > 0 ? C.up : sincePct < 0 ? C.down : C.flat;
          const turnStr = hb.turnover > 0 ? `${Number(hb.turnover).toFixed(2)}%` : '--';

          // Header row: date + weekday if revealed, else bar index
          let headLeft = lbl;
          let headRight = '';
          if (hb.date && /^\d{4}-\d{2}-\d{2}/.test(hb.date)) {
            const dPart = hb.date.slice(0, 10);
            const [yy, mm, dd] = dPart.split('-').map(Number);
            const wk = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][new Date(yy, mm - 1, dd).getDay()];
            headLeft = dPart.replace(/-/g, '/');
            headRight = hb.date.length > 10 ? hb.date.slice(11) : wk;
          }

          const rows = [
            [headLeft, headRight, C.flat, true],
            ['数值', fmtPrice(cursorPrice), colorVsPrev(cursorPrice)],
            ['开盘', fmtPrice(hb.open), colorVsPrev(hb.open)],
            ['收盘', fmtPrice(hb.close), colorVsPrev(hb.close)],
            ['最高', fmtPrice(hb.high), colorVsPrev(hb.high)],
            ['最低', fmtPrice(hb.low), colorVsPrev(hb.low)],
            ['涨幅', `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, pCol],
            ['振幅', `+${amp.toFixed(2)}%`, C.cyan],
            ['成交量', fmtVol(hb.vol), C.cyan],
            ['成交额', fmtAmt(hb.amount), C.cyan],
            ['换手率', turnStr, C.cyan],
            ['至今涨幅', `${sincePct >= 0 ? '+' : ''}${sincePct.toFixed(2)}%`, sinceCol]
          ];

          ctx.textBaseline = 'middle';
          rows.forEach(([k, v, vc, isHeader], rIdx) => {
            const extraGap = rIdx > 0 ? 4 : 0;
            const ry = boxY + padY + rowH * 0.5 + rIdx * rowH + extraGap;
            ctx.font = isHeader
              ? '12px Consolas, "Microsoft YaHei", monospace'
              : '12px "Microsoft YaHei", Consolas, sans-serif';
            ctx.fillStyle = isHeader ? C.flat : C.axisText;
            ctx.textAlign = 'left';
            ctx.fillText(k, boxX + padX, ry);

            ctx.font = '12px Consolas, "Microsoft YaHei", monospace';
            ctx.fillStyle = vc;
            ctx.textAlign = 'right';
            ctx.fillText(v, boxX + boxW - padX, ry);

            if (isHeader) {
              const sepY = Math.floor(boxY + padY + rowH + 2) + 0.5;
              ctx.strokeStyle = C.grid;
              ctx.beginPath();
              ctx.moveTo(boxX + padX, sepY);
              ctx.lineTo(boxX + boxW - padX, sepY);
              ctx.stroke();
            }
          });
        }
      }

      ctx.restore();
    }

    _renderSub(C) {
      const dpr = window.devicePixelRatio || 1;
      const ctx = this.subCtx;
      const cw = this.subCanvas.width / dpr;
      const ch = this.subCanvas.height / dpr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, cw, ch);

      const plotW = Math.max(60, cw - RIGHT_AXIS_W);
      ctx.strokeStyle = C.axisLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.floor(plotW) + 0.5, 0);
      ctx.lineTo(Math.floor(plotW) + 0.5, ch);
      ctx.stroke();

      if (!this.bars.length || !this.ind) {
        ctx.restore();
        return;
      }

      const halfH = Math.floor(ch / 2);
      // Divider between sub1 and sub2
      ctx.strokeStyle = C.axisLine;
      ctx.beginPath();
      ctx.moveTo(0, halfH + 0.5);
      ctx.lineTo(cw, halfH + 0.5);
      ctx.stroke();

      this._drawSubSlot(ctx, this.opts.sub1, 0, halfH, plotW, C);
      this._drawSubSlot(ctx, this.opts.sub2, halfH, ch - halfH, plotW, C);

      // Vertical crosshair sync
      const { start, end } = this.plot;
      if (this.crosshairVisible && this.mouse.inside && this.mouse.barIdx >= start && this.mouse.barIdx < end) {
        const cx = Math.floor(this._barIdxToX(this.mouse.barIdx)) + 0.5;
        ctx.strokeStyle = C.crosshair;
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, ch);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.restore();
    }

    _drawSubSlot(ctx, type, topY, slotH, plotW, C) {
      const { start, end, stepX } = this.plot;
      if (end <= start) return;

      const padT = 16;
      const padB = 6;
      const innerH = Math.max(18, slotH - padT - padB);
      const px = i => this._barIdxToX(i);
      let barW = stepX <= 2.2 ? 1 : Math.max(1, Math.min(Math.floor(stepX) - 2, Math.floor(stepX * 0.78)));
      if (barW > 2 && barW % 2 === 0) barW -= 1;
      const hoverIdx = this.mouse.inside && this.mouse.barIdx >= start && this.mouse.barIdx < end ? this.mouse.barIdx : end - 1;

      // Helper for Y mapping
      const mapY = (v, minV, maxV) => {
        if (maxV <= minV) return topY + padT + innerH / 2;
        return topY + padT + ((maxV - v) / (maxV - minV)) * innerH;
      };

      ctx.font = '10.5px Consolas, monospace';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';

      if (type === 'VOL') {
        let maxV = 1;
        for (let i = start; i < end; i++) {
          if (this.bars[i].vol > maxV) maxV = this.bars[i].vol;
        }
        maxV *= 1.12;

        for (let i = start; i < end; i++) {
          const b = this.bars[i];
          const x = px(i);
          const y = mapY(b.vol, 0, maxV);
          const h = Math.max(1, topY + padT + innerH - y);
          const isUp = b.close >= b.open;
          const col = isUp ? C.up : C.down;

          const bw = Math.max(1, barW);
          const bx = Math.floor(x) - Math.floor(bw / 2);
          ctx.fillStyle = col;
          ctx.fillRect(bx, y, bw, h);
        }

        this._drawLine(ctx, this.ind.volMa5, start, end, px, v => mapY(v, 0, maxV), C.ma5, 1);
        this._drawLine(ctx, this.ind.volMa10, start, end, px, v => mapY(v, 0, maxV), C.ma10, 1);

        ctx.textAlign = 'left';
        ctx.font = '10.5px Consolas, monospace';
        const hv = this.bars[hoverIdx]?.vol ?? 0;
        const m5 = this.ind.volMa5[hoverIdx];
        const m10 = this.ind.volMa10[hoverIdx];
        ctx.fillStyle = C.axisText;
        ctx.fillText(`VOL ${fmtVol(hv)}`, 6, topY + 3);
        ctx.fillStyle = C.ma5;
        ctx.fillText(`MA5:${fmtVol(m5)}`, 96, topY + 3);
        ctx.fillStyle = C.ma10;
        ctx.fillText(`MA10:${fmtVol(m10)}`, 176, topY + 3);

        ctx.fillStyle = C.axisText;
        ctx.fillText(fmtVol(maxV), plotW + 5, topY + padT);
        ctx.fillText('0', plotW + 5, topY + slotH - 13);
      } else if (type === 'MACD') {
        const { dif, dea, hist } = this.ind.macd;
        let maxAbs = 0.01;
        for (let i = start; i < end; i++) {
          maxAbs = Math.max(maxAbs, Math.abs(dif[i] || 0), Math.abs(dea[i] || 0), Math.abs(hist[i] || 0));
        }
        maxAbs *= 1.15;
        const zeroY = mapY(0, -maxAbs, maxAbs);

        ctx.strokeStyle = C.grid;
        ctx.beginPath();
        ctx.moveTo(0, Math.floor(zeroY) + 0.5);
        ctx.lineTo(plotW, Math.floor(zeroY) + 0.5);
        ctx.stroke();

        for (let i = start; i < end; i++) {
          const v = hist[i] || 0;
          const x = px(i);
          const y = mapY(v, -maxAbs, maxAbs);
          ctx.fillStyle = v >= 0 ? C.up : C.down;
          const bw = Math.max(1, Math.min(4, barW * 0.5));
          ctx.fillRect(x - bw / 2, Math.min(zeroY, y), bw, Math.max(1, Math.abs(y - zeroY)));
        }

        this._drawLine(ctx, dif, start, end, px, v => mapY(v, -maxAbs, maxAbs), C.ma5, 1.1);
        this._drawLine(ctx, dea, start, end, px, v => mapY(v, -maxAbs, maxAbs), C.ma10, 1.1);

        ctx.fillStyle = C.axisText;
        ctx.fillText('MACD(12,26,9)', 6, topY + 3);
        ctx.fillStyle = C.ma5;
        ctx.fillText(`DIF:${(dif[hoverIdx] ?? 0).toFixed(2)}`, 96, topY + 3);
        ctx.fillStyle = C.ma10;
        ctx.fillText(`DEA:${(dea[hoverIdx] ?? 0).toFixed(2)}`, 166, topY + 3);
        ctx.fillStyle = (hist[hoverIdx] ?? 0) >= 0 ? C.up : C.down;
        ctx.fillText(`柱:${(hist[hoverIdx] ?? 0).toFixed(2)}`, 236, topY + 3);

        ctx.fillStyle = C.axisUp;
        ctx.fillText(maxAbs.toFixed(2), plotW + 5, topY + padT);
        ctx.fillStyle = C.axisDown;
        ctx.fillText((-maxAbs).toFixed(2), plotW + 5, topY + slotH - 13);
      } else if (type === 'KDJ') {
        const { K, D, J } = this.ind.kdj;
        let minV = 0, maxV = 100;
        for (let i = start; i < end; i++) {
          minV = Math.min(minV, J[i]);
          maxV = Math.max(maxV, J[i]);
        }
        for (const lvl of [20, 50, 80]) {
          const ly = Math.floor(mapY(lvl, minV, maxV)) + 0.5;
          ctx.strokeStyle = C.grid;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(0, ly);
          ctx.lineTo(plotW, ly);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        this._drawLine(ctx, K, start, end, px, v => mapY(v, minV, maxV), C.ma5, 1.1);
        this._drawLine(ctx, D, start, end, px, v => mapY(v, minV, maxV), C.ma10, 1.1);
        this._drawLine(ctx, J, start, end, px, v => mapY(v, minV, maxV), C.ma20, 1.1);

        ctx.fillStyle = C.axisText;
        ctx.fillText('KDJ(9,3,3)', 6, topY + 3);
        ctx.fillStyle = C.ma5;
        ctx.fillText(`K:${(K[hoverIdx] ?? 0).toFixed(1)}`, 78, topY + 3);
        ctx.fillStyle = C.ma10;
        ctx.fillText(`D:${(D[hoverIdx] ?? 0).toFixed(1)}`, 132, topY + 3);
        ctx.fillStyle = C.ma20;
        ctx.fillText(`J:${(J[hoverIdx] ?? 0).toFixed(1)}`, 186, topY + 3);

        ctx.fillStyle = C.axisText;
        ctx.fillText('80', plotW + 5, mapY(80, minV, maxV) - 5);
        ctx.fillText('20', plotW + 5, mapY(20, minV, maxV) - 5);
      } else if (type === 'RSI') {
        const { rsi6, rsi12, rsi24 } = this.ind.rsi;
        for (const lvl of [30, 70]) {
          const ly = Math.floor(mapY(lvl, 0, 100)) + 0.5;
          ctx.strokeStyle = C.grid;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(0, ly);
          ctx.lineTo(plotW, ly);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        this._drawLine(ctx, rsi6, start, end, px, v => mapY(v, 0, 100), C.ma5, 1.1);
        this._drawLine(ctx, rsi12, start, end, px, v => mapY(v, 0, 100), C.ma10, 1.1);
        this._drawLine(ctx, rsi24, start, end, px, v => mapY(v, 0, 100), C.ma20, 1.1);

        ctx.fillStyle = C.axisText;
        ctx.fillText('RSI', 6, topY + 3);
        ctx.fillStyle = C.ma5;
        ctx.fillText(`R6:${(rsi6[hoverIdx] ?? 0).toFixed(1)}`, 40, topY + 3);
        ctx.fillStyle = C.ma10;
        ctx.fillText(`R12:${(rsi12[hoverIdx] ?? 0).toFixed(1)}`, 96, topY + 3);
        ctx.fillStyle = C.ma20;
        ctx.fillText(`R24:${(rsi24[hoverIdx] ?? 0).toFixed(1)}`, 158, topY + 3);

        ctx.fillStyle = C.axisText;
        ctx.fillText('70', plotW + 5, mapY(70, 0, 100) - 5);
        ctx.fillText('30', plotW + 5, mapY(30, 0, 100) - 5);
      } else if (type === 'OBV') {
        const { obv, ma30 } = this.ind.obv;
        let minV = Infinity, maxV = -Infinity;
        for (let i = start; i < end; i++) {
          if (obv[i] < minV) minV = obv[i];
          if (obv[i] > maxV) maxV = obv[i];
          if (ma30[i] !== null) {
            if (ma30[i] < minV) minV = ma30[i];
            if (ma30[i] > maxV) maxV = ma30[i];
          }
        }
        this._drawLine(ctx, obv, start, end, px, v => mapY(v, minV, maxV), '#b388ff', 1.2);
        this._drawLine(ctx, ma30, start, end, px, v => mapY(v, minV, maxV), C.ma10, 1.0);

        ctx.fillStyle = '#b388ff';
        ctx.fillText(`OBV:${fmtVol(obv[hoverIdx] ?? 0)}`, 6, topY + 3);
        ctx.fillStyle = C.ma10;
        ctx.fillText(`MA30:${fmtVol(ma30[hoverIdx] ?? 0)}`, 108, topY + 3);

        ctx.fillStyle = C.axisText;
        ctx.fillText(fmtVol(maxV), plotW + 5, topY + padT);
        ctx.fillText(fmtVol(minV), plotW + 5, topY + slotH - 13);
      } else if (type === 'VR') {
        const { vr, ma6 } = this.ind.vr;
        let minV = 30, maxV = 220;
        for (let i = start; i < end; i++) {
          if (vr[i] !== null) {
            minV = Math.min(minV, vr[i]);
            maxV = Math.max(maxV, vr[i]);
          }
        }
        for (const lvl of [70, 160]) {
          const ly = Math.floor(mapY(lvl, minV, maxV)) + 0.5;
          ctx.strokeStyle = C.grid;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(0, ly);
          ctx.lineTo(plotW, ly);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        this._drawLine(ctx, vr, start, end, px, v => mapY(v, minV, maxV), '#38bdf8', 1.2);
        this._drawLine(ctx, ma6, start, end, px, v => mapY(v, minV, maxV), C.ma10, 1.0);

        ctx.fillStyle = '#38bdf8';
        ctx.fillText(`VR(26):${(vr[hoverIdx] ?? 0).toFixed(1)}`, 6, topY + 3);
        ctx.fillStyle = C.ma10;
        ctx.fillText(`MA6:${(ma6[hoverIdx] ?? 0).toFixed(1)}`, 104, topY + 3);

        ctx.fillStyle = C.axisText;
        ctx.fillText('160', plotW + 5, mapY(160, minV, maxV) - 5);
        ctx.fillText('70', plotW + 5, mapY(70, minV, maxV) - 5);
      }
    }

    _drawLine(ctx, arr, start, end, px, py, color, width = 1, dash = []) {
      if (!arr) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = start; i < end; i++) {
        const v = arr[i];
        if (v === null || v === undefined || !Number.isFinite(v)) {
          started = false;
          continue;
        }
        const x = px(i);
        const y = py(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    _drawBadge(ctx, x, y, text, bg, fg) {
      ctx.save();
      ctx.font = 'bold 9.5px Consolas, sans-serif';
      const w = Math.max(13, ctx.measureText(text).width + 6);
      const h = 13;
      ctx.fillStyle = bg;
      ctx.fillRect(x - w / 2, y - h / 2, w, h);
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y + 0.5);
      ctx.restore();
    }

    _drawRightTag(ctx, plotW, y, text, bg, fg) {
      ctx.save();
      const h = 16;
      const clampedY = Math.max(h / 2, y);
      ctx.fillStyle = bg;
      ctx.fillRect(plotW + 1, clampedY - h / 2, RIGHT_AXIS_W - 2, h);
      ctx.fillStyle = fg;
      ctx.font = 'bold 10.5px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, plotW + 5, clampedY + 0.5);
      ctx.restore();
    }

    _drawHandle(ctx, x, y, color, locked) {
      ctx.save();
      ctx.fillStyle = locked ? '#6e7075' : '#161719';
      ctx.strokeStyle = locked ? '#b8bac0' : color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    _renderDrawingObject(ctx, d, isSel, tx, py, plotW, ch, C) {
      const col = d.color || '#3ca8dc';
      const lw = (d.lineWidth || 1.5) + (isSel ? 0.6 : 0);
      const dash = d.dashed ? [5, 4] : [];

      ctx.save();
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = lw;

      if (d.type === 'hline' && d.points.length >= 1) {
        const y = Math.floor(py(d.points[0].price)) + 0.5;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isSel) {
          this._drawHandle(ctx, plotW * 0.25, y, col, d.locked);
          this._drawHandle(ctx, plotW * 0.75, y, col, d.locked);
        }
      } else if (d.type === 'tline' && d.points.length >= 2) {
        const x1 = tx(d.points[0].t), y1 = py(d.points[0].price);
        const x2 = tx(d.points[1].t), y2 = py(d.points[1].price);
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isSel) {
          this._drawHandle(ctx, x1, y1, col, d.locked);
          this._drawHandle(ctx, x2, y2, col, d.locked);
        } else {
          for (const [ax, ay] of [[x1, y1], [x2, y2]]) {
            ctx.beginPath();
            ctx.arc(ax, ay, 2.3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (d.type === 'ray' && d.points.length >= 2) {
        const x1 = tx(d.points[0].t), y1 = py(d.points[0].price);
        const x2 = tx(d.points[1].t), y2 = py(d.points[1].price);
        const { ex, ey } = this._computeRayEnd(x1, y1, x2, y2, plotW, ch);
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isSel) {
          this._drawHandle(ctx, x1, y1, col, d.locked);
          this._drawHandle(ctx, x2, y2, col, d.locked);
        } else {
          for (const [ax, ay] of [[x1, y1], [x2, y2]]) {
            ctx.beginPath();
            ctx.arc(ax, ay, 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (d.type === 'measure' && d.points.length >= 2) {
        // Exact Tonghuashun 2-point 度量目标线:
        // Base box [boxLow, boxHigh] (warm brown fill + solid lines + price labels)
        // + 100.00% band (green fill + dotted top line)
        // + 200.00% band (teal-cyan fill + dotted top line)
        const [p1, p2] = d.points;
        const x1 = tx(p1.t), y1 = py(p1.price);
        const x2 = tx(p2.t), y2 = py(p2.price);
        const leftX = Math.min(x1, x2);
        const rightX = Math.max(Math.max(x1, x2), leftX + 24);
        const boxW = rightX - leftX;

        const boxLow = Math.min(p1.price, p2.price);
        const boxHigh = Math.max(p1.price, p2.price);
        const delta = Math.max(0.0001, boxHigh - boxLow);
        const p100 = boxHigh + delta;
        const p200 = boxHigh + 2 * delta;

        const yLow = Math.floor(py(boxLow)) + 0.5;
        const yHigh = Math.floor(py(boxHigh)) + 0.5;
        const y100 = Math.floor(py(p100)) + 0.5;
        const y200 = Math.floor(py(p200)) + 0.5;

        // 1. Shaded translucent bands (exact Tonghuashun brown / green / teal fills)
        ctx.fillStyle = 'rgba(148, 86, 40, 0.26)';
        ctx.fillRect(leftX, yHigh, boxW, Math.max(1, yLow - yHigh));

        ctx.fillStyle = 'rgba(30, 130, 68, 0.22)';
        ctx.fillRect(leftX, y100, boxW, Math.max(1, yHigh - y100));

        ctx.fillStyle = 'rgba(28, 122, 142, 0.24)';
        ctx.fillRect(leftX, y200, boxW, Math.max(1, y100 - y200));

        // 2. Solid base lines at boxHigh and boxLow (respects user dashed toggle if changed)
        ctx.strokeStyle = col;
        ctx.lineWidth = lw;
        ctx.setLineDash(d.dashed ? [5, 4] : []);
        ctx.beginPath();
        ctx.moveTo(leftX, yHigh);
        ctx.lineTo(rightX, yHigh);
        ctx.moveTo(leftX, yLow);
        ctx.lineTo(rightX, yLow);
        ctx.stroke();

        // 3. Bold dotted target lines at 100.00% and 200.00%
        ctx.lineWidth = Math.max(1.8, lw + 0.4);
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(leftX, y100);
        ctx.lineTo(rightX, y100);
        ctx.moveTo(leftX, y200);
        ctx.lineTo(rightX, y200);
        ctx.stroke();
        ctx.setLineDash([]);

        // 4. Left-aligned crisp labels right underneath each horizontal line
        ctx.font = '11px Consolas, Microsoft YaHei, monospace';
        ctx.fillStyle = col;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const lblX = leftX + 3;
        ctx.fillText(`${fmtPrice(boxHigh)}`, lblX, yHigh + 3);
        ctx.fillText(`${fmtPrice(boxLow)}`, lblX, yLow + 3);
        ctx.fillText(`100.00%  ${fmtPrice(p100)}`, lblX, y100 + 3);
        ctx.fillText(`200.00%  ${fmtPrice(p200)}`, lblX, y200 + 3);

        // 5. Anchor dots (black center with gold/color ring, matching screenshot)
        this._drawHandle(ctx, x1, y1, col, d.locked);
        this._drawHandle(ctx, x2, y2, col, d.locked);
      }

      ctx.restore();
    }
  }

  // Settlement Review Trajectory Mini-Chart (includes unseen future bars after dashed cyan divider!)
  function renderReviewChart(canvas, reviewBars, settleOffset, trades, playStartOffset) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width || 290));
    const h = Math.max(100, Math.floor(rect.height || 125));
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);

    const ctx = canvas.getContext('2d');
    const C = getThemeColors({});
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    if (!reviewBars || reviewBars.length < 2) {
      ctx.restore();
      return;
    }

    const padL = 8, padR = 8, padT = 16, padB = 12;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;
    const closes = reviewBars.map(b => b.close);
    const minP = Math.min(...closes);
    const maxP = Math.max(...closes);
    const span = Math.max(0.01, maxP - minP);

    const xOf = i => padL + (i / (reviewBars.length - 1)) * innerW;
    const yOf = p => padT + ((maxP - p) / span) * innerH;

    // Shaded future region
    const splitX = xOf(Math.min(reviewBars.length - 1, settleOffset));
    ctx.fillStyle = 'rgba(0, 229, 255, 0.06)';
    ctx.fillRect(splitX, padT, w - padR - splitX, innerH);

    // Historical line
    ctx.strokeStyle = C.up;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i <= Math.min(reviewBars.length - 1, settleOffset); i++) {
      const x = xOf(i), y = yOf(closes[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Future line
    if (settleOffset < reviewBars.length - 1) {
      ctx.strokeStyle = '#00e5ff';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      for (let i = settleOffset; i < reviewBars.length; i++) {
        const x = xOf(i), y = yOf(closes[i]);
        if (i === settleOffset) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Dashed vertical future divider
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(splitX, padT - 4);
    ctx.lineTo(splitX, h - padB);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#00e5ff';
    ctx.font = 'bold 10px Microsoft YaHei, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('未来', Math.min(w - 28, splitX + 4), 10);

    // Plot trade markers
    for (const tr of trades || []) {
      const rIdx = playStartOffset + tr.step;
      if (rIdx < 0 || rIdx >= reviewBars.length) continue;
      const x = xOf(rIdx);
      const y = yOf(closes[rIdx]);
      ctx.fillStyle = tr.side === 'buy' ? '#e1251b' : '#1677ff';
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 8px Consolas, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tr.side === 'buy' ? 'B' : 'S', x, y + 0.5);
    }

    ctx.restore();
  }

  // Cumulative Stats Sparkline Curve
  function renderStatsCurve(canvas, history) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(180, Math.floor(rect.width || 280));
    const h = Math.max(54, Math.floor(rect.height || 70));
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);

    const ctx = canvas.getContext('2d');
    const C = getThemeColors({});
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    if (!history || history.length === 0) {
      ctx.fillStyle = C.axisText;
      ctx.font = '11px Microsoft YaHei, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('暂无关卡净值曲线', w / 2, h / 2);
      ctx.restore();
      return;
    }

    const pts = [0];
    let acc = 0;
    for (const r of history) {
      acc += r.retPct;
      pts.push(acc);
    }

    const minV = Math.min(0, ...pts);
    const maxV = Math.max(0, ...pts);
    const span = Math.max(1, maxV - minV);
    const pad = 8;
    const innerW = w - pad * 2;
    const innerH = h - pad * 2;

    const xOf = i => pad + (i / Math.max(1, pts.length - 1)) * innerW;
    const yOf = v => pad + ((maxV - v) / span) * innerH;

    // Zero line
    const zy = Math.floor(yOf(0)) + 0.5;
    ctx.strokeStyle = C.grid;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(pad, zy);
    ctx.lineTo(w - pad, zy);
    ctx.stroke();
    ctx.setLineDash([]);

    const lastVal = pts[pts.length - 1];
    ctx.strokeStyle = lastVal >= 0 ? C.up : C.down;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    pts.forEach((v, i) => {
      const x = xOf(i), y = yOf(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // End dot
    ctx.fillStyle = lastVal >= 0 ? C.up : C.down;
    ctx.beginPath();
    ctx.arc(xOf(pts.length - 1), yOf(lastVal), 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  return {
    ChartEngine,
    renderReviewChart,
    renderStatsCurve,
    resolveMaColor,
    fmtPrice,
    fmtVol,
    fmtAmt
  };
})();
