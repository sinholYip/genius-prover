'use strict';

const fs = require('fs');
const path = require('path');
const { inferLimitPct } = require('./stockPool');
const { loadDeliveryOrders, loadQuantConfig, saveQuantConfig } = require('./storage');

const CACHE_DIR = path.join(__dirname, '..', '.cache', 'klines');

// Generic default template (user's personal strategy parameters are stored locally in gitignored data/quant-strategy.json)
const DEFAULT_QUANT_PARAMS = {
  minAvgAmtYi: 2.0,          // Liquidity gate: 20-day avg daily amount >= 2.0 亿元 (0 = off)
  requireMa60: true,         // MA20 > MA60 trend filter
  minMa20SlopePct: 0.0,      // MA20 5-day slope threshold (%)
  maxDistMa20Pct: 6.0,       // Max distance above MA20 on entry (%)
  pullbackTolPct: 2.8,       // Pullback tolerance around MA5/MA10 (%)
  maxEntryChgPct: 3.5,       // Max daily gain on entry bar (%)
  maxVolRatio: 1.65,         // Max 5-day volume ratio on pullback entry

  initPosPct: 10,            // Initial probe position (%)
  addPosPct: 10,             // Right-side profit add-on (%) -> entry cost cap = initPosPct + addPosPct
  pyramidTriggerPct: 6.0,    // Profit add-on trigger (%)

  stopLossPct: 10.0,         // Hard stop loss (%)
  ma20BreakPct: 6.0,         // MA20 breakdown stop (%)
  partialTpPct: 18.0,        // Climax partial take-profit threshold (%)
  climaxDistMa20Pct: 12.0,   // Climax distance above MA20 (%)
  trailActivatePct: 20.0,    // Trailing stop activation gain (%)
  trailDropPct: 11.0,        // Trailing stop pullback from peak (%)

  lookback: '2y',            // '1y' | '2y' | '3y'
  initialCash: 1000000,
  maxHoldings: 5,            // Max concurrent positions in multi-stock portfolio
  minBreadthPct: 0,          // Optional market breadth gate (0 = off)
  slippagePct: 0.1,          // One-way slippage (%)
  maxStocks: 200             // Max cached A-shares for local portfolio backtest
};

// In-memory short-TTL caches for full A-share market scanning
const SNAPSHOT_TTL_MS = 1000 * 60 * 5;   // 5 min
const KLINE_TTL_MS = 1000 * 60 * 15;     // 15 min
let marketSnapshotCache = { fetchedAt: 0, minCutoffYi: Infinity, rows: [], excludedSt: 0, totalSeen: 0 };
const scanKlineCache = new Map();        // code -> { fetchedAt, bars }

function isStOrExcludedName(name) {
  const s = String(name || '').trim().toUpperCase();
  if (!s) return true;
  if (s.includes('ST') || s.includes('退')) return true;
  if (s.startsWith('N') || s.startsWith('C')) return true;
  return false;
}

function isStandardAShareCode(code) {
  return /^(00|30|60|68)\d{4}$/.test(String(code || ''));
}

function getEffectiveDefaults() {
  const local = loadQuantConfig();
  return local ? { ...DEFAULT_QUANT_PARAMS, ...local } : { ...DEFAULT_QUANT_PARAMS };
}

function roundNum(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeParams(raw = {}) {
  const p = getEffectiveDefaults();
  p.minAvgAmtYi = clampNum(raw.minAvgAmtYi, 0, 50, p.minAvgAmtYi);
  if (raw.requireMa60 !== undefined) p.requireMa60 = Boolean(raw.requireMa60);
  p.minMa20SlopePct = clampNum(raw.minMa20SlopePct, -3, 5, p.minMa20SlopePct);
  p.maxDistMa20Pct = clampNum(raw.maxDistMa20Pct, 2, 20, p.maxDistMa20Pct);
  p.pullbackTolPct = clampNum(raw.pullbackTolPct, 0.8, 8, p.pullbackTolPct);
  p.maxEntryChgPct = clampNum(raw.maxEntryChgPct, 0.5, 9.5, p.maxEntryChgPct);
  p.maxVolRatio = clampNum(raw.maxVolRatio, 0.8, 4, p.maxVolRatio);

  p.initPosPct = clampNum(raw.initPosPct, 5, 50, p.initPosPct);
  p.addPosPct = clampNum(raw.addPosPct, 0, 60, p.addPosPct);
  p.pyramidTriggerPct = clampNum(raw.pyramidTriggerPct, 2, 25, p.pyramidTriggerPct);

  p.stopLossPct = clampNum(raw.stopLossPct, 2, 18, p.stopLossPct);
  p.ma20BreakPct = clampNum(raw.ma20BreakPct, 0, 8, p.ma20BreakPct);
  p.partialTpPct = clampNum(raw.partialTpPct, 6, 40, p.partialTpPct);
  p.climaxDistMa20Pct = clampNum(raw.climaxDistMa20Pct, 5, 30, p.climaxDistMa20Pct);
  p.trailActivatePct = clampNum(raw.trailActivatePct, 5, 35, p.trailActivatePct);
  p.trailDropPct = clampNum(raw.trailDropPct, 3, 20, p.trailDropPct);

  if (['1y', '2y', '3y'].includes(raw.lookback)) p.lookback = raw.lookback;
  p.initialCash = clampNum(raw.initialCash, 50000, 100000000, p.initialCash);
  p.maxHoldings = Math.round(clampNum(raw.maxHoldings, 1, 10, p.maxHoldings));
  p.minBreadthPct = clampNum(raw.minBreadthPct, 0, 80, p.minBreadthPct);
  p.slippagePct = clampNum(raw.slippagePct, 0, 1.5, p.slippagePct);
  p.maxStocks = Math.round(clampNum(raw.maxStocks, 20, 400, p.maxStocks));
  return p;
}

function getFeeRate(market, side) {
  if (market === 'hk') return 0.00125;
  return side === 'buy' ? 0.00026 : 0.00076;
}

function isLimitUpLocked(bar, limitPct) {
  if (!limitPct || !bar) return false;
  return bar.pctChg >= limitPct - 0.35 && Math.abs(bar.close - bar.high) < 0.005;
}

function isLimitDownLocked(bar, limitPct) {
  if (!limitPct || !bar) return false;
  return bar.pctChg <= -(limitPct - 0.35) && Math.abs(bar.close - bar.low) < 0.005;
}

// Fast O(N) precomputation of daily indicators for any K-line array
function computeSeriesIndicators(bars) {
  const n = bars.length;
  const ma5 = new Float64Array(n);
  const ma10 = new Float64Array(n);
  const ma20 = new Float64Array(n);
  const ma60 = new Float64Array(n);
  const vol5 = new Float64Array(n);
  const amt20 = new Float64Array(n);
  const turn20 = new Float64Array(n);

  let s5 = 0, s10 = 0, s20 = 0, s60 = 0, sv5 = 0, sa20 = 0, st20 = 0;
  for (let i = 0; i < n; i++) {
    const c = bars[i].close;
    const v = bars[i].vol || 0;
    const a = bars[i].amount || 0;
    const tu = bars[i].turnover || 0;
    s5 += c;
    s10 += c;
    s20 += c;
    s60 += c;
    sa20 += a;
    st20 += tu;

    if (i >= 5) s5 -= bars[i - 5].close;
    if (i >= 10) s10 -= bars[i - 10].close;
    if (i >= 20) {
      s20 -= bars[i - 20].close;
      sa20 -= (bars[i - 20].amount || 0);
      st20 -= (bars[i - 20].turnover || 0);
    }
    if (i >= 60) s60 -= bars[i - 60].close;

    ma5[i] = i >= 4 ? s5 / 5 : 0;
    ma10[i] = i >= 9 ? s10 / 10 : 0;
    ma20[i] = i >= 19 ? s20 / 20 : 0;
    ma60[i] = i >= 59 ? s60 / 60 : 0;
    amt20[i] = i >= 19 ? sa20 / 20 : 0;
    turn20[i] = i >= 19 ? st20 / 20 : 0;

    // 5-day average volume PRIOR to today (i-5 .. i-1) to avoid today's volume diluting ratio
    vol5[i] = i >= 5 ? sv5 / 5 : 0;
    sv5 += v;
    if (i >= 5) sv5 -= (bars[i - 5].vol || 0);
  }

  return { ma5, ma10, ma20, ma60, vol5, amt20, turn20 };
}

function getBarFeatures(bars, ind, i) {
  if (i < 60 || i >= bars.length) return null;
  const b = bars[i];
  const m5 = ind.ma5[i];
  const m10 = ind.ma10[i];
  const m20 = ind.ma20[i];
  const m60 = ind.ma60[i];
  const m20Prev5 = ind.ma20[i - 5];
  if (!m5 || !m10 || !m20 || !m60 || !m20Prev5 || b.close <= 0) return null;

  const distMa5 = ((b.close - m5) / m5) * 100;
  const distMa10 = ((b.close - m10) / m10) * 100;
  const distMa20 = ((b.close - m20) / m20) * 100;
  const distMa60 = ((b.close - m60) / m60) * 100;
  const ma20Slope = ((m20 - m20Prev5) / m20Prev5) * 100;
  const v5 = ind.vol5[i];
  const volRatio = v5 > 0 ? (b.vol || 0) / v5 : 1;

  let hi20 = -Infinity;
  let lo20 = Infinity;
  for (let k = i - 20; k < i; k++) {
    if (bars[k].high > hi20) hi20 = bars[k].high;
    if (bars[k].low < lo20) lo20 = bars[k].low;
  }
  const pos20 = hi20 > lo20 ? ((b.close - lo20) / (hi20 - lo20)) * 100 : 50;
  const avgAmt20Yi = ind.amt20 && ind.amt20[i] ? ind.amt20[i] / 1e8 : 0;
  const avgTurn20 = ind.turn20 && ind.turn20[i] ? ind.turn20[i] : 0;

  return {
    close: b.close,
    open: b.open,
    high: b.high,
    low: b.low,
    pctChg: b.pctChg || 0,
    turnover: b.turnover || 0,
    avgAmt20Yi,
    avgTurn20,
    ma5: m5,
    ma10: m10,
    ma20: m20,
    ma60: m60,
    distMa5,
    distMa10,
    distMa20,
    distMa60,
    ma20Slope,
    volRatio,
    pos20,
    bullShort: m5 > m20,
    bullLong: m20 > m60
  };
}

// Score a single bar against the user's extracted Buy DNA (0..100)
function scoreEntrySignal(feat, params) {
  if (!feat) return { score: 0, triggered: false, reasons: [] };
  let score = 0;
  const reasons = [];

  if (feat.bullShort) {
    score += 25;
    reasons.push('MA5>MA20多头');
  }
  if (feat.bullLong) {
    score += 20;
    reasons.push('MA20>MA60趋势');
  }
  if (feat.ma20Slope >= params.minMa20SlopePct) {
    score += 15;
    reasons.push(`MA20向上(+${feat.ma20Slope.toFixed(1)}%)`);
  }

  const nearMa5 = Math.abs(feat.distMa5) <= params.pullbackTolPct;
  const nearMa10 = Math.abs(feat.distMa10) <= params.pullbackTolPct;
  const aboveMa20Ok = feat.distMa20 >= -0.3 && feat.distMa20 <= params.maxDistMa20Pct;

  if (aboveMa20Ok && (nearMa5 || nearMa10)) {
    score += 20;
    if (nearMa5) reasons.push(`回踩MA5(${feat.distMa5 >= 0 ? '+' : ''}${feat.distMa5.toFixed(1)}%)`);
    else reasons.push(`回踩MA10(${feat.distMa10 >= 0 ? '+' : ''}${feat.distMa10.toFixed(1)}%)`);
  } else if (aboveMa20Ok) {
    score += 10;
    reasons.push(`MA20上方(+${feat.distMa20.toFixed(1)}%)`);
  }

  const calmCandle = feat.pctChg >= -4.5 && feat.pctChg <= params.maxEntryChgPct && feat.volRatio <= params.maxVolRatio;
  if (calmCandle) {
    score += 10;
    reasons.push(feat.pctChg <= 0 ? `缩量微阴(${feat.pctChg.toFixed(1)}%)` : `温和放量(${feat.volRatio.toFixed(2)}x)`);
  }

  if (feat.pos20 >= 30 && feat.pos20 <= 82) {
    score += 10;
  }

  const liqPass = params.minAvgAmtYi <= 0 || feat.avgAmt20Yi >= params.minAvgAmtYi;
  if (!liqPass) {
    reasons.unshift(`低流动性(${feat.avgAmt20Yi.toFixed(2)}亿<${params.minAvgAmtYi}亿)`);
  } else if (feat.avgAmt20Yi > 0) {
    reasons.push(`均额${feat.avgAmt20Yi.toFixed(1)}亿`);
  }

  const trendPass = feat.bullShort && (!params.requireMa60 || feat.bullLong) && feat.ma20Slope >= params.minMa20SlopePct;
  const entryPass = aboveMa20Ok && (nearMa5 || nearMa10) && calmCandle;
  const triggered = liqPass && trendPass && entryPass;

  return { score, liqPass, triggered, reasons };
}

// Load all cached A-share stock files from .cache/klines
function loadCachedAShareUniverse(maxStocks = 200) {
  if (!fs.existsSync(CACHE_DIR)) return [];
  let files = [];
  try {
    files = fs.readdirSync(CACHE_DIR).filter(f => f.endsWith('_qfq.json') && (f.startsWith('0.') || f.startsWith('1.')));
  } catch {
    return [];
  }

  const stocks = [];
  for (const f of files) {
    const secid = f.slice(0, -9); // strip _qfq.json
    const code = secid.slice(2);
    if (!code || code.length !== 6) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), 'utf8'));
      const bars = Array.isArray(parsed?.bars) ? parsed.bars : [];
      if (bars.length < 180) continue;
      const name = parsed.name || code;
      stocks.push({
        code,
        name,
        secid,
        market: 'a',
        limitPct: inferLimitPct(code, name, 'a'),
        latestDate: parsed.latestDate || bars[bars.length - 1]?.date || '',
        bars
      });
    } catch {
      // skip broken cache file
    }
    if (stocks.length >= maxStocks) break;
  }
  return stocks;
}

// Single-stock simulation (used for Blind-Test Quant Clone PK and single-stock validation)
function simulateSingleStock(bars, options = {}) {
  const params = normalizeParams(options.params || {});
  const strategy = options.strategy === 'baseline' ? 'baseline' : 'enhanced';
  const market = options.market === 'hk' ? 'hk' : 'a';
  const limitPct = options.limitPct !== undefined ? options.limitPct : (market === 'hk' ? null : 10);
  const initialCash = Math.max(10000, Number(options.initialCash) || 500000);
  const startIdx = Math.max(60, parseInt(options.startIdx, 10) || 60);
  const endIdx = Math.min(bars.length - 1, Number.isFinite(Number(options.endIdx)) ? Number(options.endIdx) : bars.length - 1);

  if (endIdx <= startIdx) {
    return {
      strategy,
      initialCash,
      finalTotal: initialCash,
      pnl: 0,
      retPct: 0,
      maxDrawdownPct: 0,
      tradeCount: 0,
      buyCount: 0,
      sellCount: 0,
      totalFee: 0,
      trades: []
    };
  }

  const ind = computeSeriesIndicators(bars);
  const buyFeeRate = getFeeRate(market, 'buy');
  const sellFeeRate = getFeeRate(market, 'sell');
  const slipRate = params.slippagePct / 100;

  let cash = initialCash;
  let shares = 0;
  let avgCost = 0;
  let lastBuyBar = -1;
  let openBar = -1;
  let peakPriceSinceOpen = 0;
  let addCount = 0;
  let partialTaken = false;
  let cooldownUntil = -1;
  let totalFee = 0;
  let totalSlippage = 0;

  let eqPeak = initialCash;
  let maxDd = 0;
  const trades = [];

  function execBuy(i, budget, reason) {
    const bar = bars[i];
    if (isLimitUpLocked(bar, limitPct)) return false;
    const fillPrice = roundNum(bar.close * (1 + slipRate), 3);
    const avail = Math.min(cash, budget);
    const lots = Math.floor(avail / (fillPrice * (1 + buyFeeRate)) / 100) * 100;
    if (lots < 100) return false;
    const amt = lots * fillPrice;
    const fee = amt * buyFeeRate;
    const slipCost = Math.max(0, (fillPrice - bar.close) * lots);
    cash -= (amt + fee);
    avgCost = (shares * avgCost + amt + fee) / (shares + lots);
    if (shares === 0) {
      openBar = i;
      peakPriceSinceOpen = bar.high;
      partialTaken = false;
      addCount = 0;
    }
    shares += lots;
    lastBuyBar = i;
    totalFee += fee;
    totalSlippage += slipCost;
    const eq = cash + shares * bar.close;
    trades.push({
      step: i - startIdx,
      date: bar.date || '',
      side: 'buy',
      shares: lots,
      price: fillPrice,
      mktPrice: bar.close,
      amount: roundNum(amt, 2),
      fee: roundNum(fee, 2),
      slippage: roundNum(slipCost, 2),
      positionRatioPct: eq > 0 ? roundNum((shares * bar.close / eq) * 100, 1) : 0,
      reason
    });
    return true;
  }

  function execSell(i, sellShares, reason) {
    const bar = bars[i];
    if (shares <= 0 || sellShares < 100) return false;
    if (market === 'a' && lastBuyBar === i) return false; // T+1
    if (isLimitDownLocked(bar, limitPct)) return false;
    const qty = Math.min(shares, Math.floor(sellShares / 100) * 100);
    if (qty < 100) return false;
    const fillPrice = Math.max(0.01, roundNum(bar.close * (1 - slipRate), 3));
    const amt = qty * fillPrice;
    const fee = amt * sellFeeRate;
    const slipCost = Math.max(0, (bar.close - fillPrice) * qty);
    const basis = avgCost * qty;
    const realizedPnl = (amt - fee) - basis;
    const realizedPnlPct = basis > 0 ? (realizedPnl / basis) * 100 : 0;
    cash += (amt - fee);
    shares -= qty;
    totalFee += fee;
    totalSlippage += slipCost;
    const holdDays = openBar >= 0 ? Math.max(0, i - openBar) : 0;
    if (shares <= 0) {
      shares = 0;
      avgCost = 0;
      openBar = -1;
      peakPriceSinceOpen = 0;
      addCount = 0;
      partialTaken = false;
    }
    const eq = cash + shares * bar.close;
    trades.push({
      step: i - startIdx,
      date: bar.date || '',
      side: 'sell',
      shares: qty,
      price: fillPrice,
      mktPrice: bar.close,
      amount: roundNum(amt, 2),
      fee: roundNum(fee, 2),
      slippage: roundNum(slipCost, 2),
      positionRatioPct: eq > 0 ? roundNum((shares * bar.close / eq) * 100, 1) : 0,
      realizedPnl: roundNum(realizedPnl, 2),
      realizedPnlPct: roundNum(realizedPnlPct, 2),
      holdingDays: holdDays,
      reason
    });
    return true;
  }

  for (let i = startIdx; i <= endIdx; i++) {
    const bar = bars[i];
    const feat = getBarFeatures(bars, ind, i);
    const eq = cash + shares * bar.close;
    if (eq > eqPeak) eqPeak = eq;
    const dd = eqPeak > 0 ? ((eqPeak - eq) / eqPeak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;

    if (!feat) continue;

    if (shares > 0 && bar.high > peakPriceSinceOpen) {
      peakPriceSinceOpen = bar.high;
    }

    const canSellToday = shares > 0 && (market === 'hk' || lastBuyBar < i);
    const unrealPct = shares > 0 && avgCost > 0 ? ((bar.close - avgCost) / avgCost) * 100 : 0;
    const peakGainPct = shares > 0 && avgCost > 0 ? ((peakPriceSinceOpen - avgCost) / avgCost) * 100 : 0;
    const dropFromPeakPct = peakPriceSinceOpen > 0 ? ((peakPriceSinceOpen - bar.close) / peakPriceSinceOpen) * 100 : 0;

    if (strategy === 'enhanced') {
      // --- ENHANCED PERSONAL STRATEGY ---
      if (canSellToday) {
        // 1. Hard stop-loss
        if (unrealPct <= -params.stopLossPct) {
          if (execSell(i, shares, `硬止损(${unrealPct.toFixed(1)}%)`)) {
            cooldownUntil = i + 3;
            continue;
          }
        }
        // 2. Effective MA20 trend breakdown stop
        if (feat.distMa20 <= -params.ma20BreakPct && unrealPct < 5) {
          if (execSell(i, shares, `跌破MA20(${feat.distMa20.toFixed(1)}%)`)) {
            cooldownUntil = i + 2;
            continue;
          }
        }
        // 3. Trailing stop after meaningful rally
        if (peakGainPct >= params.trailActivatePct && (dropFromPeakPct >= params.trailDropPct || bar.close < feat.ma20)) {
          if (execSell(i, shares, `移动止盈(${unrealPct.toFixed(1)}%)`)) {
            cooldownUntil = i + 2;
            continue;
          }
        }
        // 4. Climax partial profit take (matches user's winning sell DNA: far above MA20 + red/heavy vol)
        if (
          !partialTaken &&
          unrealPct >= params.partialTpPct &&
          feat.distMa20 >= params.climaxDistMa20Pct &&
          bar.pctChg < 0 &&
          feat.volRatio >= 1.15
        ) {
          const half = Math.floor((shares / 2) / 100) * 100;
          if (half >= 100 && execSell(i, half, `高位滞涨减半(+${unrealPct.toFixed(1)}%)`)) {
            partialTaken = true;
            continue;
          }
        }
      }

      // Entry / Right-side profit pyramid
      if (shares === 0) {
        if (i >= cooldownUntil) {
          const sig = scoreEntrySignal(feat, params);
          if (sig.triggered) {
            const budget = eq * (params.initPosPct / 100);
            execBuy(i, budget, `首仓多头回踩(${sig.score}分)`);
          }
        }
      } else if (addCount === 0 && params.addPosPct > 0) {
        // Strictly right-side profit add-on: NEVER average down!
        if (
          unrealPct >= params.pyramidTriggerPct &&
          feat.bullShort &&
          feat.distMa20 >= 0 &&
          feat.distMa20 <= params.maxDistMa20Pct + 5 &&
          i > openBar
        ) {
          // Respect single-stock entry cost cap (initPosPct + addPosPct): if already >= cap by cost, do not add
          const capPct = params.initPosPct + params.addPosPct;
          const curCostRatioPct = eq > 0 ? ((shares * avgCost) / eq) * 100 : 0;
          const roomPct = Math.max(0, capPct - curCostRatioPct);
          const budget = eq * (Math.min(params.addPosPct, roomPct) / 100);
          if (budget > 0 && execBuy(i, budget, `浮盈+${unrealPct.toFixed(1)}%右侧加仓(限${capPct}%)`)) {
            addCount += 1;
          }
        }
      }
    } else {
      // --- BASELINE HABIT CLONE (fixed ~12% slice, allows left-side dip add-ons, early take profit) ---
      if (canSellToday) {
        if (unrealPct >= 10 && feat.distMa20 >= 6 && bar.pctChg < 0) {
          if (execSell(i, shares, `早期止盈(+${unrealPct.toFixed(1)}%)`)) {
            cooldownUntil = i + 2;
            continue;
          }
        }
        if (unrealPct <= -15) {
          if (execSell(i, shares, `深套被动止损(${unrealPct.toFixed(1)}%)`)) {
            cooldownUntil = i + 3;
            continue;
          }
        }
      }

      if (shares === 0 && i >= cooldownUntil) {
        const nearEntry = feat.distMa20 >= -4 && feat.distMa20 <= 6 && Math.abs(feat.distMa5) <= 3.5 && feat.pctChg <= 3.5;
        if (nearEntry) {
          execBuy(i, eq * 0.12, '固定轻仓建仓');
        }
      } else if (shares > 0 && addCount < 3 && i - lastBuyBar >= 6) {
        // Models user's old habit: averaging down on dips below MA20
        if (unrealPct <= -4 && feat.distMa20 < -1.5) {
          if (execBuy(i, eq * 0.12, `左侧补仓(${unrealPct.toFixed(1)}%)`)) {
            addCount += 1;
          }
        }
      }
    }
  }

  const endBar = bars[endIdx];
  const finalTotal = cash + shares * endBar.close;
  if (finalTotal > eqPeak) eqPeak = finalTotal;
  const endDd = eqPeak > 0 ? ((eqPeak - finalTotal) / eqPeak) * 100 : 0;
  if (endDd > maxDd) maxDd = endDd;

  const pnl = finalTotal - initialCash;
  const retPct = initialCash > 0 ? (pnl / initialCash) * 100 : 0;
  const buys = trades.filter(t => t.side === 'buy');
  const sells = trades.filter(t => t.side === 'sell');

  return {
    strategy,
    initialCash: roundNum(initialCash, 2),
    finalTotal: roundNum(finalTotal, 2),
    pnl: roundNum(pnl, 2),
    retPct: roundNum(retPct, 2),
    maxDrawdownPct: roundNum(maxDd, 2),
    sharesEnd: shares,
    endPrice: endBar.close,
    tradeCount: trades.length,
    buyCount: buys.length,
    sellCount: sells.length,
    totalFee: roundNum(totalFee, 2),
    totalSlippage: roundNum(totalSlippage, 2),
    slippagePct: params.slippagePct,
    trades
  };
}

// Multi-stock realistic portfolio backtest over real calendar dates (Enhanced vs Baseline vs Equal-Weight Hold)
function runPortfolioBacktest(rawParams = {}) {
  const params = normalizeParams(rawParams);
  const stocks = loadCachedAShareUniverse(params.maxStocks);
  if (!stocks.length) {
    return { error: '本地 .cache/klines 暂无缓存行情数据，请先运行 npm run sync 拉取历史 K 线' };
  }

  const lookbackDays = params.lookback === '1y' ? 245 : params.lookback === '3y' ? 730 : 490;

  // Build unified sorted trading calendar across cached stocks
  const dateSet = new Set();
  const prepared = [];
  for (const st of stocks) {
    if (st.bars.length < 120) continue;
    const ind = computeSeriesIndicators(st.bars);
    const dateToIdx = new Map();
    for (let i = 0; i < st.bars.length; i++) {
      const d = st.bars[i].date;
      dateToIdx.set(d, i);
      dateSet.add(d);
    }
    prepared.push({ ...st, ind, dateToIdx });
  }

  const allDates = [...dateSet].sort();
  if (allDates.length < 80) {
    return { error: '可用交易日长度不足，无法回测' };
  }

  const simDates = allDates.slice(-Math.min(lookbackDays, allDates.length));
  const startDate = simDates[0];
  const endDate = simDates[simDates.length - 1];

  function simulatePortfolio(mode) {
    let cash = params.initialCash;
    const positions = new Map(); // code -> { stock, shares, avgCost, openDateIdx, lastBuyDateIdx, peakPrice, addCount, partialTaken }
    const cooldowns = new Map(); // code -> dateIdx
    const closedTrades = [];
    let totalFee = 0;
    let totalSlippage = 0;
    let totalBuys = 0;
    let totalSells = 0;
    let peakEq = params.initialCash;
    let maxDd = 0;
    let maxDdStart = startDate;
    let maxDdEnd = startDate;
    let curPeakDate = startDate;

    const equityCurve = [];
    const dailyRets = [];
    let prevEq = params.initialCash;

    const buyFeeRate = getFeeRate('a', 'buy');
    const sellFeeRate = getFeeRate('a', 'sell');
    const slipRate = params.slippagePct / 100;
    const singleCapPct = Math.min(100 / params.maxHoldings, params.initPosPct + params.addPosPct);
    const initSlotRatio = Math.min(singleCapPct, params.initPosPct) / 100;
    const addSlotRatio = Math.max(0, Math.min(singleCapPct - params.initPosPct, params.addPosPct)) / 100;

    for (let dIdx = 0; dIdx < simDates.length; dIdx++) {
      const date = simDates[dIdx];

      // Mark-to-market current equity before orders
      let posVal = 0;
      for (const pos of positions.values()) {
        const bi = pos.stock.dateToIdx.get(date);
        if (bi !== undefined) {
          pos.lastPrice = pos.stock.bars[bi].close;
          if (pos.stock.bars[bi].high > pos.peakPrice) {
            pos.peakPrice = pos.stock.bars[bi].high;
          }
        }
        posVal += pos.shares * pos.lastPrice;
      }
      let equity = cash + posVal;

      // 1. Evaluate exits & profit add-ons on held positions
      for (const [code, pos] of [...positions.entries()]) {
        const bi = pos.stock.dateToIdx.get(date);
        if (bi === undefined || bi < 60) continue;
        const bar = pos.stock.bars[bi];
        const feat = getBarFeatures(pos.stock.bars, pos.stock.ind, bi);
        if (!feat) continue;

        const canSell = pos.lastBuyDateIdx < dIdx && !isLimitDownLocked(bar, pos.stock.limitPct);
        const unrealPct = pos.avgCost > 0 ? ((bar.close - pos.avgCost) / pos.avgCost) * 100 : 0;
        const peakGainPct = pos.avgCost > 0 ? ((pos.peakPrice - pos.avgCost) / pos.avgCost) * 100 : 0;
        const dropFromPeakPct = pos.peakPrice > 0 ? ((pos.peakPrice - bar.close) / pos.peakPrice) * 100 : 0;

        const doSell = (qty, reason) => {
          const q = Math.min(pos.shares, Math.floor(qty / 100) * 100);
          if (q < 100) return false;
          const fillPrice = Math.max(0.01, roundNum(bar.close * (1 - slipRate), 3));
          const amt = q * fillPrice;
          const fee = amt * sellFeeRate;
          const slipCost = Math.max(0, (bar.close - fillPrice) * q);
          const basis = pos.avgCost * q;
          const rPnl = (amt - fee) - basis;
          const rPnlPct = basis > 0 ? (rPnl / basis) * 100 : 0;
          cash += (amt - fee);
          pos.shares -= q;
          totalFee += fee;
          totalSlippage += slipCost;
          totalSells += 1;
          closedTrades.push({
            code: pos.stock.code,
            name: pos.stock.name,
            openDate: simDates[pos.openDateIdx],
            closeDate: date,
            holdingDays: Math.max(1, dIdx - pos.openDateIdx),
            buyPrice: roundNum(pos.avgCost, 2),
            sellPrice: fillPrice,
            shares: q,
            pnl: roundNum(rPnl, 2),
            pnlPct: roundNum(rPnlPct, 2),
            reason
          });
          if (pos.shares <= 0) {
            positions.delete(code);
            cooldowns.set(code, dIdx + 3);
          }
          return true;
        };

        if (mode === 'enhanced') {
          if (canSell) {
            if (unrealPct <= -params.stopLossPct) {
              if (doSell(pos.shares, '硬止损')) continue;
            }
            if (feat.distMa20 <= -params.ma20BreakPct && unrealPct < 5) {
              if (doSell(pos.shares, '破MA20止损')) continue;
            }
            if (peakGainPct >= params.trailActivatePct && (dropFromPeakPct >= params.trailDropPct || bar.close < feat.ma20)) {
              if (doSell(pos.shares, '移动止盈')) continue;
            }
            if (
              !pos.partialTaken &&
              unrealPct >= params.partialTpPct &&
              feat.distMa20 >= params.climaxDistMa20Pct &&
              bar.pctChg < 0 &&
              feat.volRatio >= 1.15
            ) {
              const half = Math.floor((pos.shares / 2) / 100) * 100;
              if (half >= 100 && doSell(half, '高位滞涨减半')) {
                pos.partialTaken = true;
                continue;
              }
            }
          }

          // Right-side profit pyramid add-on (strictly capped by single-stock entry cost cap; rallied weight >20% is untouched)
          if (
            pos.addCount === 0 &&
            addSlotRatio > 0 &&
            unrealPct >= params.pyramidTriggerPct &&
            feat.bullShort &&
            feat.distMa20 >= 0 &&
            feat.distMa20 <= params.maxDistMa20Pct + 5 &&
            !isLimitUpLocked(bar, pos.stock.limitPct)
          ) {
            const fillPrice = roundNum(bar.close * (1 + slipRate), 3);
            const curCostRatio = equity > 0 ? (pos.shares * pos.avgCost) / equity : 0;
            const roomRatio = Math.max(0, (singleCapPct / 100) - curCostRatio);
            const budget = Math.min(cash, equity * Math.min(addSlotRatio, roomRatio));
            const lots = Math.floor(budget / (fillPrice * (1 + buyFeeRate)) / 100) * 100;
            if (lots >= 100) {
              const amt = lots * fillPrice;
              const fee = amt * buyFeeRate;
              const slipCost = Math.max(0, (fillPrice - bar.close) * lots);
              cash -= (amt + fee);
              pos.avgCost = (pos.shares * pos.avgCost + amt + fee) / (pos.shares + lots);
              pos.shares += lots;
              pos.lastBuyDateIdx = dIdx;
              pos.addCount += 1;
              totalFee += fee;
              totalSlippage += slipCost;
              totalBuys += 1;
            }
          }
        } else {
          // Baseline habit mode
          if (canSell) {
            if (unrealPct >= 10 && feat.distMa20 >= 6 && bar.pctChg < 0) {
              if (doSell(pos.shares, '早期止盈')) continue;
            }
            if (unrealPct <= -15) {
              if (doSell(pos.shares, '深套被动止损')) continue;
            }
          }
          if (pos.addCount < 3 && dIdx - pos.lastBuyDateIdx >= 6 && unrealPct <= -4 && feat.distMa20 < -1.5 && !isLimitUpLocked(bar, pos.stock.limitPct)) {
            const fillPrice = roundNum(bar.close * (1 + slipRate), 3);
            const budget = Math.min(cash, equity * 0.10);
            const lots = Math.floor(budget / (fillPrice * (1 + buyFeeRate)) / 100) * 100;
            if (lots >= 100) {
              const amt = lots * fillPrice;
              const fee = amt * buyFeeRate;
              const slipCost = Math.max(0, (fillPrice - bar.close) * lots);
              cash -= (amt + fee);
              pos.avgCost = (pos.shares * pos.avgCost + amt + fee) / (pos.shares + lots);
              pos.shares += lots;
              pos.lastBuyDateIdx = dIdx;
              pos.addCount += 1;
              totalFee += fee;
              totalSlippage += slipCost;
              totalBuys += 1;
            }
          }
        }
      }

      // 2. Scan for new entries if free slots remain (with optional market breadth regime gate)
      let breadthAllow = true;
      if (mode === 'enhanced' && params.minBreadthPct > 0) {
        let above = 0;
        let total = 0;
        for (const st of prepared) {
          const bi = st.dateToIdx.get(date);
          if (bi === undefined || bi < 20) continue;
          const m20 = st.ind.ma20[bi];
          if (!m20) continue;
          total++;
          if (st.bars[bi].close > m20) above++;
        }
        const breadthPct = total > 0 ? (above / total) * 100 : 100;
        if (breadthPct < params.minBreadthPct) breadthAllow = false;
      }

      if (breadthAllow && positions.size < params.maxHoldings && cash > equity * 0.05) {
        const candidates = [];
        for (const st of prepared) {
          if (positions.has(st.code)) continue;
          const cd = cooldowns.get(st.code);
          if (cd !== undefined && dIdx < cd) continue;
          const bi = st.dateToIdx.get(date);
          if (bi === undefined || bi < 60) continue;
          const bar = st.bars[bi];
          if (isLimitUpLocked(bar, st.limitPct)) continue;
          const feat = getBarFeatures(st.bars, st.ind, bi);
          if (!feat) continue;

          if (mode === 'enhanced') {
            const sig = scoreEntrySignal(feat, params);
            if (sig.triggered) {
              // Red-box v2 calm pullback ranking: favor red/calm pullback closest to MA5 without overextension
              const rankScore = sig.score
                + (bar.pctChg <= 0 ? 3 : 0)
                - Math.abs(feat.distMa5)
                - Math.max(0, feat.distMa20 - 2) * 0.5;
              candidates.push({ st, bar, score: rankScore });
            }
          } else {
            const nearEntry = feat.distMa20 >= -4 && feat.distMa20 <= 6 && Math.abs(feat.distMa5) <= 3.5 && feat.pctChg <= 3.5;
            if (nearEntry) {
              candidates.push({ st, bar, score: 50 - Math.abs(feat.distMa5) });
            }
          }
        }

        candidates.sort((a, b) => b.score - a.score);
        for (const cand of candidates) {
          if (positions.size >= params.maxHoldings) break;
          const targetRatio = mode === 'enhanced' ? initSlotRatio : 0.10;
          const fillPrice = roundNum(cand.bar.close * (1 + slipRate), 3);
          const budget = Math.min(cash, equity * targetRatio);
          const lots = Math.floor(budget / (fillPrice * (1 + buyFeeRate)) / 100) * 100;
          if (lots < 100) continue;
          const amt = lots * fillPrice;
          const fee = amt * buyFeeRate;
          const slipCost = Math.max(0, (fillPrice - cand.bar.close) * lots);
          cash -= (amt + fee);
          totalFee += fee;
          totalSlippage += slipCost;
          totalBuys += 1;
          positions.set(cand.st.code, {
            stock: cand.st,
            shares: lots,
            avgCost: (amt + fee) / lots,
            lastPrice: cand.bar.close,
            peakPrice: cand.bar.high,
            openDateIdx: dIdx,
            lastBuyDateIdx: dIdx,
            addCount: 0,
            partialTaken: false
          });
        }
      }

      // End-of-day mark-to-market
      let eodPos = 0;
      for (const pos of positions.values()) {
        const bi = pos.stock.dateToIdx.get(date);
        if (bi !== undefined) pos.lastPrice = pos.stock.bars[bi].close;
        eodPos += pos.shares * pos.lastPrice;
      }
      const eodEq = cash + eodPos;
      if (eodEq > peakEq) {
        peakEq = eodEq;
        curPeakDate = date;
      }
      const dd = peakEq > 0 ? ((peakEq - eodEq) / peakEq) * 100 : 0;
      if (dd > maxDd) {
        maxDd = dd;
        maxDdStart = curPeakDate;
        maxDdEnd = date;
      }
      if (dIdx > 0 && prevEq > 0) {
        dailyRets.push((eodEq - prevEq) / prevEq);
      }
      prevEq = eodEq;
      equityCurve.push(roundNum((eodEq / params.initialCash - 1) * 100, 2));
    }

    const finalEq = prevEq;
    const totalRetPct = ((finalEq / params.initialCash) - 1) * 100;
    const years = Math.max(0.1, simDates.length / 245);
    const annualRetPct = (Math.pow(Math.max(0.01, finalEq / params.initialCash), 1 / years) - 1) * 100;

    const meanDaily = dailyRets.length ? dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length : 0;
    const varDaily = dailyRets.length ? dailyRets.reduce((a, b) => a + (b - meanDaily) ** 2, 0) / dailyRets.length : 0;
    const stdDaily = Math.sqrt(varDaily);
    const sharpe = stdDaily > 0 ? (meanDaily / stdDaily) * Math.sqrt(245) : 0;
    const calmar = maxDd > 0 ? annualRetPct / maxDd : 0;

    const wins = closedTrades.filter(t => t.pnl > 0);
    const losses = closedTrades.filter(t => t.pnl <= 0);
    const avgWinPct = wins.length ? wins.reduce((a, b) => a + b.pnlPct, 0) / wins.length : 0;
    const avgLossPct = losses.length ? losses.reduce((a, b) => a + b.pnlPct, 0) / losses.length : 0;
    const grossWin = wins.reduce((a, b) => a + b.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((a, b) => a + b.pnl, 0));
    const avgHoldDays = closedTrades.length ? closedTrades.reduce((a, b) => a + b.holdingDays, 0) / closedTrades.length : 0;

    return {
      metrics: {
        initialCash: params.initialCash,
        finalEquity: roundNum(finalEq, 2),
        netPnl: roundNum(finalEq - params.initialCash, 2),
        totalRetPct: roundNum(totalRetPct, 2),
        annualRetPct: roundNum(annualRetPct, 2),
        maxDrawdownPct: roundNum(maxDd, 2),
        maxDdWindow: `${maxDdStart} ~ ${maxDdEnd}`,
        sharpe: roundNum(sharpe, 2),
        calmar: roundNum(calmar, 2),
        closedCount: closedTrades.length,
        openCount: positions.size,
        totalBuys,
        totalSells,
        winRatePct: closedTrades.length ? roundNum((wins.length / closedTrades.length) * 100, 1) : 0,
        avgWinPct: roundNum(avgWinPct, 2),
        avgLossPct: roundNum(avgLossPct, 2),
        payoffRatio: avgLossPct < 0 ? roundNum(avgWinPct / Math.abs(avgLossPct), 2) : 0,
        profitFactor: grossLoss > 0 ? roundNum(grossWin / grossLoss, 2) : 0,
        avgHoldDays: roundNum(avgHoldDays, 1),
        totalFee: roundNum(totalFee, 2),
        totalSlippage: roundNum(totalSlippage, 2),
        slippagePct: params.slippagePct
      },
      equityCurve,
      recentTrades: closedTrades.slice(-24).reverse()
    };
  }

  // Equal-weight Buy & Hold benchmark across the same cached universe
  const benchmarkCurve = [];
  const startPrices = new Map();
  for (const st of prepared) {
    for (const d of simDates) {
      const bi = st.dateToIdx.get(d);
      if (bi !== undefined) {
        startPrices.set(st.code, st.bars[bi].close);
        break;
      }
    }
  }
  const lastPrices = new Map(startPrices);
  for (const d of simDates) {
    let sumRel = 0;
    let cnt = 0;
    for (const st of prepared) {
      const p0 = startPrices.get(st.code);
      if (!p0) continue;
      const bi = st.dateToIdx.get(d);
      if (bi !== undefined) lastPrices.set(st.code, st.bars[bi].close);
      sumRel += (lastPrices.get(st.code) / p0 - 1) * 100;
      cnt++;
    }
    benchmarkCurve.push(cnt > 0 ? roundNum(sumRel / cnt, 2) : 0);
  }

  const enhanced = simulatePortfolio('enhanced');
  const baseline = simulatePortfolio('baseline');
  const benchRet = benchmarkCurve.length ? benchmarkCurve[benchmarkCurve.length - 1] : 0;

  return {
    params,
    universeCount: prepared.length,
    startDate,
    endDate,
    tradingDays: simDates.length,
    benchmarkRetPct: benchRet,
    enhanced: enhanced.metrics,
    baseline: baseline.metrics,
    curves: {
      dates: simDates,
      enhanced: enhanced.equityCurve,
      baseline: baseline.equityCurve,
      benchmark: benchmarkCurve
    },
    recentTrades: enhanced.recentTrades
  };
}

// Fetch full A-share market snapshot sorted descending by today's amount (excludes ST, delisting, BSE, suspended)
async function fetchFullAShareSnapshot(minTodayAmtYi = 1.0, forceRefresh = false) {
  const now = Date.now();
  const targetCutoffYi = Math.max(0.5, Number(minTodayAmtYi) || 1.0);
  if (
    !forceRefresh &&
    marketSnapshotCache.rows.length > 0 &&
    now - marketSnapshotCache.fetchedAt < SNAPSHOT_TTL_MS &&
    marketSnapshotCache.minCutoffYi <= targetCutoffYi
  ) {
    return marketSnapshotCache;
  }

  const rows = [];
  const seen = new Set();
  let excludedSt = 0;
  let totalSeen = 0;
  const maxPages = 35; // Up to top 3,500 A-shares by daily turnover amount
  const batchSize = 5;

  let stopEarly = false;
  for (let startPage = 1; startPage <= maxPages && !stopEarly; startPage += batchSize) {
    const pageNums = [];
    for (let p = startPage; p < startPage + batchSize && p <= maxPages; p++) {
      pageNums.push(p);
    }

    const batchResults = await Promise.all(pageNums.map(async pn => {
      const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${pn}&num=100&sort=amount&asc=0&node=hs_a`;
      try {
        const resp = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
          signal: AbortSignal.timeout(5000)
        });
        if (!resp.ok) return [];
        const arr = await resp.json();
        return Array.isArray(arr) ? arr : [];
      } catch {
        return [];
      }
    }));

    for (const arr of batchResults) {
      if (!arr.length) {
        stopEarly = true;
        continue;
      }
      for (const item of arr) {
        const code = String(item.code || '').trim();
        const name = String(item.name || '').trim();
        if (!code || seen.has(code)) continue;
        seen.add(code);
        totalSeen += 1;

        const close = parseFloat(item.trade);
        const pctChg = parseFloat(item.changepercent);
        const amount = Number(item.amount) || 0;
        const turnover = parseFloat(item.turnoverratio) || 0;
        const amtYi = amount / 1e8;

        if (!isStandardAShareCode(code)) continue;
        if (isStOrExcludedName(name)) {
          excludedSt += 1;
          continue;
        }
        if (!Number.isFinite(close) || close <= 0 || amount <= 0) continue;

        rows.push({
          code,
          name,
          symbol: String(item.symbol || ((code.startsWith('6') ? 'sh' : 'sz') + code)),
          close,
          pctChg: Number.isFinite(pctChg) ? pctChg : 0,
          amount,
          amtYi,
          turnover
        });
      }
      const lastAmtYi = (Number(arr[arr.length - 1]?.amount) || 0) / 1e8;
      if (arr.length < 100 || lastAmtYi < targetCutoffYi) {
        stopEarly = true;
      }
    }
  }

  if (rows.length > 0) {
    marketSnapshotCache = {
      fetchedAt: now,
      minCutoffYi: targetCutoffYi,
      rows,
      excludedSt,
      totalSeen
    };
  }
  return marketSnapshotCache;
}

// Multi-source 95-day qfq K-line fetch (in-memory 30m cache -> fresh local disk -> Eastmoney push2his -> Sina -> disk fallback)
async function fetchRecentKlinesForScan(code, name, diskCacheMap, latestSnapDate = '') {
  const now = Date.now();
  const cached = scanKlineCache.get(code);
  if (cached && now - cached.fetchedAt < KLINE_TTL_MS * 2 && cached.bars.length >= 65) {
    return cached.bars;
  }

  // Reuse fresh local disk cache (avoids unnecessary network requests for already-synced stocks)
  const diskSt = diskCacheMap?.get(code);
  if (diskSt && Array.isArray(diskSt.bars) && diskSt.bars.length >= 65) {
    const diskDate = diskSt.latestDate || diskSt.bars[diskSt.bars.length - 1]?.date || '';
    if (latestSnapDate && diskDate >= latestSnapDate) {
      return diskSt.bars.slice(-100);
    }
  }

  // Source 1: Eastmoney push2his (exact qfq + exact amount + exact turnover across all A-share boards)
  const mkt = code.startsWith('6') ? 1 : 0;
  const emUrl = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${mkt}.${code}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=1&end=20500101&lmt=95`;
  try {
    const resp = await fetch(emUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(4000)
    });
    if (resp.ok) {
      const json = await resp.json();
      const klines = json?.data?.klines;
      if (Array.isArray(klines) && klines.length >= 65) {
        const bars = [];
        for (let i = 0; i < klines.length; i++) {
          const parts = klines[i].split(',');
          if (parts.length < 7) continue;
          const open = parseFloat(parts[1]);
          const close = parseFloat(parts[2]);
          const high = parseFloat(parts[3]);
          const low = parseFloat(parts[4]);
          const volLots = parseFloat(parts[5]);
          const amount = parseFloat(parts[6]);
          const pctChg = parts[8] !== undefined ? parseFloat(parts[8]) : 0;
          const turnover = parts[10] !== undefined ? parseFloat(parts[10]) : 0;
          if (!Number.isFinite(open) || !Number.isFinite(close) || close <= 0) continue;
          const volShares = Math.max(0, Math.round((Number.isFinite(volLots) ? volLots : 0) * 100));
          bars.push({
            date: parts[0],
            open: +open.toFixed(3),
            high: +high.toFixed(3),
            low: +low.toFixed(3),
            close: +close.toFixed(3),
            vol: volShares,
            amount: Math.max(0, Math.round(Number.isFinite(amount) ? amount : volShares * close)),
            pctChg: Number.isFinite(pctChg) ? +pctChg.toFixed(2) : 0,
            turnover: Number.isFinite(turnover) ? +Math.max(0, turnover).toFixed(2) : 0
          });
        }
        if (bars.length >= 65) {
          scanKlineCache.set(code, { fetchedAt: now, bars });
          return bars;
        }
      }
    }
  } catch {
    // try Sina fallback
  }

  // Source 2: Sina daily K-line fallback
  const symbol = `${code.startsWith('6') ? 'sh' : 'sz'}${code}`;
  const sinaUrl = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=95`;
  try {
    const resp = await fetch(sinaUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4000)
    });
    if (resp.ok) {
      const arr = await resp.json();
      if (Array.isArray(arr) && arr.length >= 65) {
        const bars = [];
        let prevClose = null;
        for (const row of arr) {
          const open = parseFloat(row.open);
          const close = parseFloat(row.close);
          const high = parseFloat(row.high);
          const low = parseFloat(row.low);
          const volShares = Math.max(0, Math.round(parseFloat(row.volume) || 0));
          if (!Number.isFinite(open) || !Number.isFinite(close) || close <= 0) continue;
          const pctChg = prevClose ? ((close - prevClose) / prevClose) * 100 : 0;
          bars.push({
            date: String(row.day || '').slice(0, 10),
            open: +open.toFixed(3),
            high: +high.toFixed(3),
            low: +low.toFixed(3),
            close: +close.toFixed(3),
            vol: volShares,
            amount: Math.round(volShares * close),
            pctChg: +pctChg.toFixed(2),
            turnover: 0
          });
          prevClose = close;
        }
        if (bars.length >= 65) {
          scanKlineCache.set(code, { fetchedAt: now, bars });
          return bars;
        }
      }
    }
  } catch {
    // fallback to disk cache
  }

  return diskSt?.bars || null;
}

function buildScoredScanItem(code, name, bars, params, snapRow = null) {
  const i = bars.length - 1;
  if (i < 60) return null;
  const bar = bars[i];
  const ind = computeSeriesIndicators(bars);
  const feat = getBarFeatures(bars, ind, i);
  if (!feat) return null;

  const isSt = isStOrExcludedName(name);
  const sig = scoreEntrySignal(feat, params);

  let riskLight = 'yellow';
  let signalLabel = '观望';
  if (isSt) {
    riskLight = 'red';
    signalLabel = 'ST/退市·避开';
  } else if (!sig.liqPass) {
    riskLight = 'red';
    signalLabel = `低流动性(<${params.minAvgAmtYi}亿)`;
  } else if (sig.triggered) {
    riskLight = 'green';
    signalLabel = '强匹配买点';
  } else if (feat.bullShort && feat.distMa20 >= 0 && sig.score >= 65) {
    riskLight = 'green';
    signalLabel = feat.distMa20 > params.maxDistMa20Pct ? '多头偏高·等回踩' : '多头关注';
  } else if (!feat.bullShort && feat.distMa20 < -1.5) {
    riskLight = 'red';
    signalLabel = 'MA20下方·禁补仓';
  } else if (feat.distMa20 < -1.5) {
    riskLight = 'red';
    signalLabel = '破位警戒';
  }

  const hardStop = bar.close * (1 - params.stopLossPct / 100);
  const ma20Stop = feat.ma20 * (1 - params.ma20BreakPct / 100);
  const stopLossPrice = roundNum(Math.min(hardStop, ma20Stop > 0 ? ma20Stop : hardStop), 2);
  const addOnPrice = roundNum(bar.close * (1 + params.pyramidTriggerPct / 100), 2);
  const takeProfitPrice = roundNum(bar.close * (1 + params.partialTpPct / 100), 2);

  return {
    code,
    name,
    date: bar.date,
    close: bar.close,
    pctChg: roundNum(snapRow?.pctChg ?? bar.pctChg, 2),
    turnover: roundNum(snapRow?.turnover ?? bar.turnover, 2),
    avgAmt20Yi: roundNum(feat.avgAmt20Yi, 2),
    todayAmtYi: roundNum(snapRow ? snapRow.amtYi : (bar.amount || 0) / 1e8, 2),
    avgTurn20: roundNum(feat.avgTurn20, 2),
    liqPass: !isSt && sig.liqPass,
    score: isSt ? 0 : sig.score,
    triggered: !isSt && sig.triggered,
    riskLight,
    signalLabel,
    ma5: roundNum(feat.ma5, 2),
    ma10: roundNum(feat.ma10, 2),
    ma20: roundNum(feat.ma20, 2),
    ma60: roundNum(feat.ma60, 2),
    distMa5: roundNum(feat.distMa5, 2),
    distMa20: roundNum(feat.distMa20, 2),
    ma20Slope: roundNum(feat.ma20Slope, 2),
    volRatio: roundNum(feat.volRatio, 2),
    pos20: roundNum(feat.pos20, 1),
    plan: {
      initPosPct: params.initPosPct,
      addPosPct: params.addPosPct,
      stopLossPrice,
      addOnPrice,
      takeProfitPrice
    },
    reasons: isSt ? ['ST/退市风险标的'] : sig.reasons
  };
}

// Full A-share market async scanner (excludes ST/delisting & illiquid stocks, falls back cleanly to local cache if offline)
async function runMarketScanner(rawParams = {}) {
  const params = normalizeParams(rawParams);
  const query = String(rawParams.query || '').trim().toUpperCase();
  const scope = rawParams.scope === 'cache' ? 'cache' : 'market';
  const limit = Math.round(clampNum(rawParams.limit, 5, 100, 40));

  if (scope === 'cache') {
    return { ...runDailyScanner(rawParams), source: 'local_cache' };
  }

  const diskMap = new Map();
  for (const st of loadCachedAShareUniverse(400)) {
    diskMap.set(st.code, st);
  }

  const minTodayCutoffYi = params.minAvgAmtYi > 0 ? Math.max(0.6, params.minAvgAmtYi * 0.65) : 0.8;
  const snap = await fetchFullAShareSnapshot(minTodayCutoffYi, Boolean(rawParams.forceRefresh));

  // Offline / network blocked on snapshot -> try direct single-stock Tencent lookup if exact 6-digit code, else local cache fallback
  if (!snap || !snap.rows || !snap.rows.length) {
    if (query && isStandardAShareCode(query)) {
      const bars = await fetchRecentKlinesForScan(query, query, diskMap);
      if (bars && bars.length >= 65) {
        const diskHit = diskMap.get(query);
        const item = buildScoredScanItem(query, diskHit?.name || query, bars, params, null);
        if (item) {
          return {
            source: 'direct_quote',
            latestDate: item.date,
            scannedCount: 1,
            filteredLowLiqCount: item.liqPass ? 0 : 1,
            triggeredCount: item.triggered ? 1 : 0,
            bullCount: item.riskLight === 'green' ? 1 : 0,
            redCount: item.riskLight === 'red' ? 1 : 0,
            marketBreadthPct: item.distMa20 >= 0 ? 100 : 0,
            regimeWarning: false,
            query,
            params,
            items: [item]
          };
        }
      }
    }
    return { ...runDailyScanner(rawParams), source: 'local_cache_fallback' };
  }

  let targets = [];
  if (query) {
    targets = snap.rows.filter(r => r.code.toUpperCase().includes(query) || r.name.toUpperCase().includes(query));
    // If user typed an exact 6-digit A-share code not in the liquid snapshot, still allow direct lookup
    if (!targets.length && isStandardAShareCode(query)) {
      const diskHit = diskMap.get(query);
      targets = [{ code: query, name: diskHit?.name || query, close: 0, pctChg: 0, amount: 0, amtYi: 0, turnover: 0 }];
    }
    targets = targets.slice(0, 30);
  } else {
    // Stage 1 pre-filter across ALL liquid non-ST A-shares: keep calm/pullback daily candles for deep 90-day K-line scoring
    const calmPool = snap.rows.filter(r =>
      r.amtYi >= minTodayCutoffYi &&
      r.pctChg >= -5.0 &&
      r.pctChg <= params.maxEntryChgPct + 0.5
    );
    // Prioritize highest-liquidity calm pullback candidates (polite concurrency to avoid upstream rate limiting)
    const deepLimit = Math.round(clampNum(rawParams.deepLimit, 60, 400, 180));
    targets = calmPool.slice(0, deepLimit);
  }

  // Stage 2 concurrent K-line fetch & scoring (polite concurrency = 8)
  const scored = [];
  const concurrency = 8;
  for (let idx = 0; idx < targets.length; idx += concurrency) {
    const batch = targets.slice(idx, idx + concurrency);
    const batchOut = await Promise.all(batch.map(async row => {
      const bars = await fetchRecentKlinesForScan(row.code, row.name, diskMap);
      if (!bars || bars.length < 65) return null;
      return buildScoredScanItem(row.code, row.name, bars, params, row.amount > 0 ? row : null);
    }));
    for (const item of batchOut) {
      if (item) scored.push(item);
    }
  }

  let latestDate = '';
  for (const x of scored) {
    if (x.date > latestDate) latestDate = x.date;
  }

  const filteredLowLiqCount = scored.filter(x => !x.liqPass).length;
  const outputPool = query ? scored : scored.filter(x => x.liqPass);

  outputPool.sort((a, b) => {
    if (a.triggered !== b.triggered) return a.triggered ? -1 : 1;
    if (a.liqPass !== b.liqPass) return a.liqPass ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    const aCalm = (a.pctChg <= 0 ? 3 : 0) - Math.abs(a.distMa5);
    const bCalm = (b.pctChg <= 0 ? 3 : 0) - Math.abs(b.distMa5);
    return bCalm - aCalm;
  });

  const triggeredCount = scored.filter(x => x.triggered).length;
  const bullCount = scored.filter(x => x.riskLight === 'green').length;
  const redCount = scored.filter(x => x.riskLight === 'red').length;
  const aboveMa20Count = scored.filter(x => x.distMa20 >= 0).length;
  const marketBreadthPct = scored.length ? roundNum((aboveMa20Count / scored.length) * 100, 1) : 0;

  return {
    source: 'full_market',
    latestDate,
    marketTotalSeen: snap.totalSeen,
    marketLiquidPool: snap.rows.length,
    excludedStCount: snap.excludedSt,
    scannedCount: scored.length,
    filteredLowLiqCount,
    triggeredCount,
    bullCount,
    redCount,
    marketBreadthPct,
    regimeWarning: params.minBreadthPct > 0 && marketBreadthPct < params.minBreadthPct,
    query,
    params,
    items: outputPool.slice(0, limit)
  };
}

// Local cached A-share scanner (synchronous fallback)
function runDailyScanner(rawParams = {}) {
  const params = normalizeParams(rawParams);
  const query = String(rawParams.query || '').trim().toUpperCase();
  const limit = Math.round(clampNum(rawParams.limit, 5, 100, 40));
  const stocks = loadCachedAShareUniverse(400);

  if (!stocks.length) {
    return { error: '本地 .cache/klines 暂无缓存股票数据，请先运行 npm run sync 同步行情' };
  }

  let latestDate = '';
  let excludedStCount = 0;
  const allScored = [];

  for (const st of stocks) {
    if (!query && isStOrExcludedName(st.name)) {
      excludedStCount++;
      continue;
    }
    const item = buildScoredScanItem(st.code, st.name, st.bars, params, null);
    if (!item) continue;
    if (item.date > latestDate) latestDate = item.date;
    allScored.push(item);
  }

  const filteredLowLiqCount = allScored.filter(x => !x.liqPass).length;
  const filtered = query
    ? allScored.filter(x => x.code.toUpperCase().includes(query) || x.name.toUpperCase().includes(query))
    : allScored.filter(x => x.liqPass);

  filtered.sort((a, b) => {
    if (a.triggered !== b.triggered) return a.triggered ? -1 : 1;
    if (a.liqPass !== b.liqPass) return a.liqPass ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    const aCalm = (a.pctChg <= 0 ? 3 : 0) - Math.abs(a.distMa5);
    const bCalm = (b.pctChg <= 0 ? 3 : 0) - Math.abs(b.distMa5);
    return bCalm - aCalm;
  });

  const triggeredCount = allScored.filter(x => x.triggered).length;
  const bullCount = allScored.filter(x => x.riskLight === 'green').length;
  const redCount = allScored.filter(x => x.riskLight === 'red').length;
  const aboveMa20Count = allScored.filter(x => x.distMa20 >= 0).length;
  const marketBreadthPct = allScored.length ? roundNum((aboveMa20Count / allScored.length) * 100, 1) : 0;

  return {
    source: 'local_cache',
    latestDate,
    excludedStCount,
    scannedCount: allScored.length,
    filteredLowLiqCount,
    triggeredCount,
    bullCount,
    redCount,
    marketBreadthPct,
    regimeWarning: params.minBreadthPct > 0 && marketBreadthPct < params.minBreadthPct,
    query,
    params,
    items: filtered.slice(0, limit)
  };
}

// Dynamically extract user's personal quantitative DNA from archived delivery orders
function extractPersonalDna() {
  const { total, stats, records } = loadDeliveryOrders({ order: 'asc' });
  const cacheMap = new Map();
  for (const st of loadCachedAShareUniverse(400)) {
    cacheMap.set(st.code, st);
  }

  const winBuys = [];
  const lossBuys = [];
  const winSells = [];
  const lossSells = [];
  let bullMaxPosSum = 0, bullCount = 0;
  let bearMaxPosSum = 0, bearCount = 0;
  const hiLiqRounds = [];
  const loLiqRounds = [];

  for (const r of records) {
    const trades = Array.isArray(r.trades) ? r.trades : [];
    if (!trades.length) continue;
    const maxPos = Math.max(0, ...trades.map(t => Number(t.positionRatioPct) || 0));
    if (String(r.shape || '').includes('主升浪')) {
      bullMaxPosSum += maxPos;
      bullCount++;
    } else if (String(r.shape || '').includes('单边下跌')) {
      bearMaxPosSum += maxPos;
      bearCount++;
    }

    const st = cacheMap.get(r.stock?.code);
    if (!st) continue;
    const ind = computeSeriesIndicators(st.bars);
    const byDate = new Map(st.bars.map((b, i) => [b.date, i]));
    const firstBi = byDate.get(trades[0].date);
    if (firstBi !== undefined && firstBi >= 20) {
      const amtYi = ind.amt20[firstBi] / 1e8;
      const item = { ret: Number(r.summary?.retPct) || 0, pnl: Number(r.summary?.pnl) || 0 };
      if (amtYi >= DEFAULT_QUANT_PARAMS.minAvgAmtYi) hiLiqRounds.push(item);
      else loLiqRounds.push(item);
    }
    for (const t of trades) {
      const bi = byDate.get(t.date);
      if (bi === undefined || bi < 60) continue;
      const feat = getBarFeatures(st.bars, ind, bi);
      if (!feat) continue;
      if (t.side === 'buy') {
        if ((r.summary?.retPct || 0) > 0) winBuys.push(feat);
        else lossBuys.push(feat);
      } else {
        if ((t.realizedPnl || 0) > 0) winSells.push({ ...feat, pnlPct: t.realizedPnlPct || 0, hold: t.holdingDays || 0 });
        else lossSells.push({ ...feat, pnlPct: t.realizedPnlPct || 0, hold: t.holdingDays || 0 });
      }
    }
  }

  const pct = (arr, fn) => arr.length ? roundNum((arr.filter(fn).length / arr.length) * 100, 1) : 0;
  const avg = (arr, fn) => arr.length ? roundNum(arr.reduce((a, b) => a + fn(b), 0) / arr.length, 2) : 0;

  return {
    archivedRounds: total,
    summaryStats: stats,
    matchedBuys: winBuys.length + lossBuys.length,
    matchedSells: winSells.length + lossSells.length,
    winBuyProfile: {
      count: winBuys.length,
      ma5GtMa20Pct: pct(winBuys, x => x.bullShort),
      ma20GtMa60Pct: pct(winBuys, x => x.bullLong),
      ma20SlopePosPct: pct(winBuys, x => x.ma20Slope > 0),
      avgDistMa5Pct: avg(winBuys, x => x.distMa5),
      avgDistMa20Pct: avg(winBuys, x => x.distMa20),
      avgDayChgPct: avg(winBuys, x => x.pctChg),
      avgVolRatio: avg(winBuys, x => x.volRatio)
    },
    lossBuyProfile: {
      count: lossBuys.length,
      ma5GtMa20Pct: pct(lossBuys, x => x.bullShort),
      ma20GtMa60Pct: pct(lossBuys, x => x.bullLong),
      avgDistMa20Pct: avg(lossBuys, x => x.distMa20),
      avgDistMa60Pct: avg(lossBuys, x => x.distMa60)
    },
    sellProfile: {
      winCount: winSells.length,
      lossCount: lossSells.length,
      avgWinPct: avg(winSells, x => x.pnlPct),
      avgWinHoldDays: avg(winSells, x => x.hold),
      avgWinDistMa20Pct: avg(winSells, x => x.distMa20),
      avgLossPct: avg(lossSells, x => x.pnlPct),
      avgLossDistMa20Pct: avg(lossSells, x => x.distMa20)
    },
    positionAsymmetry: {
      bullAvgPeakPosPct: bullCount ? roundNum(bullMaxPosSum / bullCount, 1) : 0,
      bearAvgPeakPosPct: bearCount ? roundNum(bearMaxPosSum / bearCount, 1) : 0
    },
    liquidityEdge: {
      thresholdYi: DEFAULT_QUANT_PARAMS.minAvgAmtYi,
      hiLiqCount: hiLiqRounds.length,
      hiLiqWinRatePct: pct(hiLiqRounds, x => x.ret > 0),
      hiLiqAvgRetPct: avg(hiLiqRounds, x => x.ret),
      hiLiqNetPnl: roundNum(hiLiqRounds.reduce((a, b) => a + b.pnl, 0), 2),
      loLiqCount: loLiqRounds.length,
      loLiqWinRatePct: pct(loLiqRounds, x => x.ret > 0),
      loLiqAvgRetPct: avg(loLiqRounds, x => x.ret),
      loLiqNetPnl: roundNum(loLiqRounds.reduce((a, b) => a + b.pnl, 0), 2)
    },
    recommendedParams: DEFAULT_QUANT_PARAMS
  };
}

// Run Quant Clone PK on an exact blind-test session slice (zero spoiler!)
function runRoundClonePk(session, step, rawParams = {}) {
  if (!session || !Array.isArray(session.allBars) || !session.allBars.length) return null;
  const endIdx = Math.min(session.allBars.length - 1, session.startIdx + Math.max(0, parseInt(step, 10) || 0));
  const effParams = normalizeParams(rawParams);
  const enhanced = simulateSingleStock(session.allBars, {
    strategy: 'enhanced',
    market: session.market,
    limitPct: session.stock?.limitPct,
    initialCash: session.initialCash || 500000,
    startIdx: session.startIdx,
    endIdx,
    params: effParams
  });
  let maxAmtYi = 0;
  if (session.market === 'a' && effParams.minAvgAmtYi > 0) {
    const ind = computeSeriesIndicators(session.allBars);
    for (let i = session.startIdx; i <= endIdx; i++) {
      const a = (ind.amt20[i] || 0) / 1e8;
      if (a > maxAmtYi) maxAmtYi = a;
    }
  }
  const skippedLowLiq = session.market === 'a' && effParams.minAvgAmtYi > 0 && enhanced.tradeCount === 0 && maxAmtYi < effParams.minAvgAmtYi;
  // Strip real dates before sending back to blind-test settle response!
  const blindTrades = enhanced.trades.map(t => ({
    step: t.step,
    side: t.side,
    price: t.price,
    shares: t.shares,
    positionRatioPct: t.positionRatioPct,
    realizedPnlPct: t.realizedPnlPct ?? null,
    reason: t.reason
  }));
  return {
    retPct: enhanced.retPct,
    pnl: enhanced.pnl,
    maxDrawdownPct: enhanced.maxDrawdownPct,
    tradeCount: enhanced.tradeCount,
    buyCount: enhanced.buyCount,
    sellCount: enhanced.sellCount,
    totalFee: enhanced.totalFee,
    totalSlippage: enhanced.totalSlippage,
    slippagePct: enhanced.slippagePct,
    minAvgAmtYi: effParams.minAvgAmtYi,
    skippedLowLiq,
    sharesEnd: enhanced.sharesEnd,
    trades: blindTrades
  };
}

// Replay all archived delivery-order rounds head-to-head: User vs Quant Clone vs Buy&Hold
function runArchivedRoundsPk(rawParams = {}) {
  const params = normalizeParams(rawParams);
  const { records } = loadDeliveryOrders({ order: 'desc' });
  const cacheMap = new Map();
  for (const st of loadCachedAShareUniverse(400)) {
    cacheMap.set(st.code, st);
  }

  const rows = [];
  let userSum = 0, cloneSum = 0, holdSum = 0;
  let userWins = 0, cloneWins = 0, cloneBeatUser = 0;
  let userWorst = 0, cloneWorst = 0;

  for (const r of records) {
    const code = r.stock?.code;
    const st = code ? cacheMap.get(code) : null;
    if (!st || !r.periodRange?.startDate || !r.periodRange?.endDate) continue;
    const sIdx = st.bars.findIndex(b => b.date === r.periodRange.startDate);
    const eIdx = st.bars.findIndex(b => b.date === r.periodRange.endDate);
    if (sIdx < 60 || eIdx <= sIdx) continue;

    const clone = simulateSingleStock(st.bars, {
      strategy: 'enhanced',
      market: r.market || 'a',
      limitPct: r.stock?.limitPct ?? st.limitPct,
      initialCash: r.summary?.initialCash || 500000,
      startIdx: sIdx,
      endIdx: eIdx,
      params
    });

    const userRet = roundNum(r.summary?.retPct || 0, 2);
    const holdRet = roundNum(r.summary?.holdRetPct || 0, 2);
    const cloneRet = clone.retPct;
    const active = (r.summary?.tradeCount || 0) > 0;

    if (active) {
      userSum += userRet;
      cloneSum += cloneRet;
      holdSum += holdRet;
      if (userRet > 0) userWins++;
      if (cloneRet > 0) cloneWins++;
      if (cloneRet > userRet) cloneBeatUser++;
      if (userRet < userWorst) userWorst = userRet;
      if (cloneRet < cloneWorst) cloneWorst = cloneRet;
    }

    rows.push({
      id: r.id,
      settledTime: r.settledTime,
      code,
      name: r.stock?.name || st.name,
      shape: r.shape || '',
      dateSpan: `${r.periodRange.startDate}~${r.periodRange.endDate}`,
      active,
      userRetPct: userRet,
      userTrades: r.summary?.tradeCount || 0,
      cloneRetPct: cloneRet,
      cloneMaxDdPct: clone.maxDrawdownPct,
      cloneTrades: clone.tradeCount,
      holdRetPct: holdRet,
      diffPct: roundNum(cloneRet - userRet, 2)
    });
  }

  const activeCount = rows.filter(x => x.active).length;
  return {
    totalMatched: rows.length,
    activeCount,
    summary: {
      userAvgRetPct: activeCount ? roundNum(userSum / activeCount, 2) : 0,
      cloneAvgRetPct: activeCount ? roundNum(cloneSum / activeCount, 2) : 0,
      holdAvgRetPct: activeCount ? roundNum(holdSum / activeCount, 2) : 0,
      userWinRatePct: activeCount ? roundNum((userWins / activeCount) * 100, 1) : 0,
      cloneWinRatePct: activeCount ? roundNum((cloneWins / activeCount) * 100, 1) : 0,
      cloneBeatUserCount: cloneBeatUser,
      userWorstPct: roundNum(userWorst, 2),
      cloneWorstPct: roundNum(cloneWorst, 2)
    },
    rows
  };
}

module.exports = {
  DEFAULT_QUANT_PARAMS,
  getEffectiveDefaults,
  normalizeParams,
  loadQuantConfig,
  saveQuantConfig,
  extractPersonalDna,
  simulateSingleStock,
  runPortfolioBacktest,
  runDailyScanner,
  runMarketScanner,
  runRoundClonePk,
  runArchivedRoundsPk
};
