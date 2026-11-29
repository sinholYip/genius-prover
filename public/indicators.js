'use strict';

window.Indicators = (function () {
  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values.length) return out;
    const k = 2 / (period + 1);
    let prev = values[0];
    out[0] = prev;
    for (let i = 1; i < values.length; i++) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function calcBOLL(closes, period = 20, mult = 2) {
    const mid = sma(closes, period);
    const upper = new Array(closes.length).fill(null);
    const lower = new Array(closes.length).fill(null);
    for (let i = period - 1; i < closes.length; i++) {
      const m = mid[i];
      let sq = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const d = closes[j] - m;
        sq += d * d;
      }
      const std = Math.sqrt(sq / period);
      upper[i] = m + mult * std;
      lower[i] = m - mult * std;
    }
    return { mid, upper, lower };
  }

  function calcMACD(closes, fast = 12, slow = 26, sig = 9) {
    const emaFast = ema(closes, fast);
    const emaSlow = ema(closes, slow);
    const dif = closes.map((_, i) => emaFast[i] - emaSlow[i]);
    const dea = ema(dif, sig);
    const hist = dif.map((v, i) => (v - dea[i]) * 2);
    return { dif, dea, hist };
  }

  function calcKDJ(bars, n = 9) {
    const len = bars.length;
    const K = new Array(len).fill(50);
    const D = new Array(len).fill(50);
    const J = new Array(len).fill(50);

    for (let i = 0; i < len; i++) {
      const from = Math.max(0, i - n + 1);
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = from; j <= i; j++) {
        if (bars[j].high > hi) hi = bars[j].high;
        if (bars[j].low < lo) lo = bars[j].low;
      }
      const rsv = hi === lo ? 50 : ((bars[i].close - lo) / (hi - lo)) * 100;
      K[i] = i === 0 ? (2 / 3) * 50 + (1 / 3) * rsv : (2 / 3) * K[i - 1] + (1 / 3) * rsv;
      D[i] = i === 0 ? (2 / 3) * 50 + (1 / 3) * K[i] : (2 / 3) * D[i - 1] + (1 / 3) * K[i];
      J[i] = 3 * K[i] - 2 * D[i];
    }
    return { K, D, J };
  }

  function calcRSI(closes, period) {
    const out = new Array(closes.length).fill(null);
    if (closes.length < 2) return out;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      if (i <= period) {
        avgGain += gain;
        avgLoss += loss;
        if (i === period) {
          avgGain /= period;
          avgLoss /= period;
          out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
        }
      } else {
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
        out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      }
    }
    return out;
  }

  function calcOBV(bars) {
    const obv = new Array(bars.length).fill(0);
    for (let i = 1; i < bars.length; i++) {
      if (bars[i].close > bars[i - 1].close) obv[i] = obv[i - 1] + bars[i].vol;
      else if (bars[i].close < bars[i - 1].close) obv[i] = obv[i - 1] - bars[i].vol;
      else obv[i] = obv[i - 1];
    }
    const ma30 = sma(obv, 30);
    return { obv, ma30 };
  }

  function calcVR(bars, period = 26) {
    const vr = new Array(bars.length).fill(null);
    for (let i = period; i < bars.length; i++) {
      let avs = 0;
      let bvs = 0;
      let cvs = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const prev = bars[j - 1].close;
        const cur = bars[j].close;
        if (cur > prev) avs += bars[j].vol;
        else if (cur < prev) bvs += bars[j].vol;
        else cvs += bars[j].vol;
      }
      const denom = bvs + 0.5 * cvs;
      vr[i] = denom > 0 ? Math.min(500, ((avs + 0.5 * cvs) / denom) * 100) : 100;
    }
    const ma6 = sma(vr.map(v => v ?? 100), 6).map((v, i) => (vr[i] === null ? null : v));
    return { vr, ma6 };
  }

  function computeAll(bars, limitPct, maPeriods) {
    const len = bars.length;
    const closes = bars.map(b => b.close);
    const vols = bars.map(b => b.vol);

    const ma5 = sma(closes, 5);
    const ma10 = sma(closes, 10);
    const ma20 = sma(closes, 20);
    const ma60 = sma(closes, 60);
    const customMa = { 5: ma5, 10: ma10, 20: ma20, 60: ma60 };
    if (Array.isArray(maPeriods)) {
      for (const rawP of maPeriods) {
        const p = Math.floor(Number(rawP));
        if (Number.isFinite(p) && p >= 1 && p <= 500 && !customMa[p]) {
          customMa[p] = sma(closes, p);
        }
      }
    }
    const boll = calcBOLL(closes, 20, 2);

    const volMa5 = sma(vols, 5);
    const volMa10 = sma(vols, 10);
    const macd = calcMACD(closes);
    const kdj = calcKDJ(bars, 9);
    const rsi6 = calcRSI(closes, 6);
    const rsi12 = calcRSI(closes, 12);
    const rsi24 = calcRSI(closes, 24);
    const obv = calcOBV(bars);
    const vr = calcVR(bars, 26);

    // Gaps (up / down — track unfilled & partial narrowing just like Tonghuashun)
    const gaps = [];
    for (let i = 1; i < len; i++) {
      if (bars[i].low > bars[i - 1].high * 1.0005) {
        let top = bars[i].low;
        const bottom = bars[i - 1].high;
        let filled = false;
        for (let k = i + 1; k < len; k++) {
          if (bars[k].low <= bottom) {
            filled = true;
            break;
          }
          if (bars[k].low < top) top = bars[k].low;
        }
        if (!filled && top > bottom) {
          gaps.push({ type: 'up', startIdx: i, endIdx: len - 1, top, bottom, filled: false });
        }
      } else if (bars[i].high < bars[i - 1].low * 0.9995) {
        const top = bars[i - 1].low;
        let bottom = bars[i].high;
        let filled = false;
        for (let k = i + 1; k < len; k++) {
          if (bars[k].high >= top) {
            filled = true;
            break;
          }
          if (bars[k].high > bottom) bottom = bars[k].high;
        }
        if (!filled && top > bottom) {
          gaps.push({ type: 'down', startIdx: i, endIdx: len - 1, top, bottom, filled: false });
        }
      }
    }

    // Per-bar limit-up (涨停) / limit-down (跌停) / broken limit-up (炸板) / pried limit-down (翘板) detection
    const signals = new Array(len);
    for (let i = 0; i < len; i++) {
      const b = bars[i];
      const prev = i > 0 ? bars[i - 1] : null;
      let limit = null; // 'up' | 'down' | 'brokenUp' | 'priedDown'
      if (limitPct && prev && prev.close > 0) {
        const eps = Math.max(0.012, prev.close * 0.0018);
        const upPrice = +(prev.close * (1 + limitPct / 100)).toFixed(2);
        const dnPrice = +(prev.close * (1 - limitPct / 100)).toFixed(2);
        const hitUp = b.high >= upPrice - eps;
        const closeUp = b.close >= upPrice - eps;
        const hitDn = b.low <= dnPrice + eps;
        const closeDn = b.close <= dnPrice + eps;

        if (closeUp) limit = 'up';
        else if (closeDn) limit = 'down';
        else if (hitUp) limit = 'brokenUp';   // 炸板：盘中触及涨停但未封住
        else if (hitDn) limit = 'priedDown';  // 翘板：盘中触及跌停但被翘开
      }
      signals[i] = { limit };
    }

    return {
      ma5, ma10, ma20, ma60,
      customMa,
      boll,
      volMa5, volMa10,
      macd, kdj,
      rsi: { rsi6, rsi12, rsi24 },
      obv, vr,
      gaps,
      signals
    };
  }

  return { computeAll, sma };
})();
