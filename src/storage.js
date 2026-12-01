'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROFILE_PATH = path.join(DATA_DIR, 'profile.json');
const ACTIVE_SESSION_PATH = path.join(DATA_DIR, 'active-session.json');
const DELIVERY_ORDERS_PATH = path.join(DATA_DIR, 'delivery-orders.jsonl');
const QUANT_CONFIG_PATH = path.join(DATA_DIR, 'quant-strategy.json');

const DEFAULT_BASE_CAPITAL = 500000;

const DEFAULT_PROFILE = {
  theme: 'dark',
  chartPrefs: null,
  baseCapital: DEFAULT_BASE_CAPITAL,
  accountEquity: DEFAULT_BASE_CAPITAL,
  stats: [] // [{ retPct, pnl, initialCash, finalTotal, trades, buys, violations, market, mode, ts }]
};

function computeCompoundedEquity(baseCapital, stats) {
  let eq = Number(baseCapital) > 0 ? Number(baseCapital) : DEFAULT_BASE_CAPITAL;
  for (const s of stats || []) {
    if (s && Number.isFinite(s.retPct)) {
      eq = eq * (1 + s.retPct / 100);
    }
  }
  return Math.max(10000, +eq.toFixed(2));
}

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    // ignore
  }
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWriteJson(filePath, obj) {
  ensureDataDir();
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      // ignore disk write error
    }
  }
}

function loadProfile() {
  const data = safeReadJson(PROFILE_PATH, null);
  if (!data || typeof data !== 'object') {
    return { ...DEFAULT_PROFILE, stats: [] };
  }
  const stats = Array.isArray(data.stats) ? data.stats : [];
  const baseCapital = Number.isFinite(data.baseCapital) && data.baseCapital > 0 ? data.baseCapital : DEFAULT_BASE_CAPITAL;
  const accountEquity = Number.isFinite(data.accountEquity) && data.accountEquity > 0
    ? +data.accountEquity.toFixed(2)
    : computeCompoundedEquity(baseCapital, stats);
  return {
    theme: data.theme === 'light' ? 'light' : 'dark',
    chartPrefs: data.chartPrefs && typeof data.chartPrefs === 'object' ? data.chartPrefs : null,
    baseCapital,
    accountEquity,
    stats
  };
}

function saveProfile(patch) {
  const cur = loadProfile();
  const nextStats = Array.isArray(patch.stats) ? patch.stats.slice(-500) : cur.stats;
  const nextBase = Number.isFinite(patch.baseCapital) && patch.baseCapital > 0 ? patch.baseCapital : cur.baseCapital;
  let nextEquity = cur.accountEquity;
  if (Number.isFinite(patch.accountEquity) && patch.accountEquity > 0) {
    nextEquity = +patch.accountEquity.toFixed(2);
  } else if (Array.isArray(patch.stats)) {
    nextEquity = computeCompoundedEquity(nextBase, nextStats);
  }
  const next = {
    theme: patch.theme === 'light' || patch.theme === 'dark' ? patch.theme : cur.theme,
    chartPrefs: patch.chartPrefs !== undefined ? patch.chartPrefs : cur.chartPrefs,
    baseCapital: nextBase,
    accountEquity: nextEquity,
    stats: nextStats
  };
  safeWriteJson(PROFILE_PATH, next);
  return next;
}

function appendStatRecord(entry) {
  const cur = loadProfile();
  if (entry.ts && cur.stats.some(s => s.ts === entry.ts)) {
    return cur;
  }
  cur.stats.push(entry);
  cur.stats = cur.stats.slice(-500);
  if (Number.isFinite(entry.finalTotal) && entry.finalTotal > 0) {
    cur.accountEquity = Math.max(10000, +entry.finalTotal.toFixed(2));
  } else if (Number.isFinite(entry.retPct)) {
    cur.accountEquity = Math.max(10000, +(cur.accountEquity * (1 + entry.retPct / 100)).toFixed(2));
  }
  safeWriteJson(PROFILE_PATH, cur);
  return cur;
}

function loadActiveSession() {
  const data = safeReadJson(ACTIVE_SESSION_PATH, null);
  if (!data || !data.session || !data.session.id || !Array.isArray(data.session.allBars)) {
    return null;
  }
  return data;
}

function saveActiveSession(session, clientState) {
  if (!session) return;
  // Strip non-serializable Map cache before saving
  const serializableSession = {
    id: session.id,
    createdAt: session.createdAt,
    market: session.market,
    duration: session.duration,
    fq: session.fq,
    mode: session.mode,
    difficulty: session.difficulty,
    leverage: session.leverage || 1,
    slippagePct: Number(session.slippagePct) || 0,
    initialCash: session.initialCash,
    stock: session.stock,
    allBars: session.allBars,
    startIdx: session.startIdx,
    durationBars: session.durationBars,
    synthetic: session.synthetic,
    revealed: session.revealed
  };
  safeWriteJson(ACTIVE_SESSION_PATH, {
    savedAt: Date.now(),
    session: serializableSession,
    clientState: clientState || null
  });
}

function clearActiveSession() {
  try {
    if (fs.existsSync(ACTIVE_SESSION_PATH)) {
      fs.unlinkSync(ACTIVE_SESSION_PATH);
    }
  } catch {
    // ignore
  }
}

function roundNum(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function formatLocalTimestamp(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now());
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function readAllDeliveryOrdersRaw() {
  try {
    if (!fs.existsSync(DELIVERY_ORDERS_PATH)) return [];
    const raw = fs.readFileSync(DELIVERY_ORDERS_PATH, 'utf8');
    if (!raw) return [];
    const lines = raw.split(/\r?\n/);
    const records = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          records.push(parsed);
        }
      } catch {
        // skip corrupted line
      }
    }
    return records;
  } catch {
    return [];
  }
}

function summarizeDeliveryOrders(records) {
  const totalRounds = records.length;
  let activeRounds = 0;
  let winRounds = 0;
  let totalTrades = 0;
  let totalBuys = 0;
  let totalSells = 0;
  let violationBuys = 0;
  let netPnl = 0;
  let totalFee = 0;
  let totalInterest = 0;
  let sumRet = 0;
  let sumAlpha = 0;

  for (const r of records) {
    const s = r.summary || {};
    const trades = Number(s.tradeCount) || (Array.isArray(r.trades) ? r.trades.length : 0);
    const buys = Number(s.buyCount) || 0;
    const sells = Number(s.sellCount) || 0;
    const viol = Number(s.violationBuys) || 0;
    const ret = Number(s.retPct) || 0;
    const alpha = Number(s.alphaPct) || 0;

    if (trades > 0) {
      activeRounds += 1;
      if (ret > 0) winRounds += 1;
      sumRet += ret;
      sumAlpha += alpha;
    }
    totalTrades += trades;
    totalBuys += buys;
    totalSells += sells;
    violationBuys += viol;
    netPnl += Number(s.pnl) || 0;
    totalFee += Number(s.totalFee) || 0;
    totalInterest += Number(s.totalInterest) || 0;
  }

  return {
    totalRounds,
    activeRounds,
    winRounds,
    winRatePct: activeRounds > 0 ? roundNum((winRounds / activeRounds) * 100, 1) : 0,
    totalTrades,
    totalBuys,
    totalSells,
    violationBuys,
    rightSideBuyRatePct: totalBuys > 0 ? roundNum(((totalBuys - violationBuys) / totalBuys) * 100, 1) : 100,
    netPnl: roundNum(netPnl, 2),
    totalFee: roundNum(totalFee, 2),
    totalInterest: roundNum(totalInterest, 2),
    avgRetPct: activeRounds > 0 ? roundNum(sumRet / activeRounds, 2) : 0,
    avgAlphaPct: activeRounds > 0 ? roundNum(sumAlpha / activeRounds, 2) : 0
  };
}

function loadDeliveryOrders(options = {}) {
  const all = readAllDeliveryOrdersRaw();
  const stats = summarizeDeliveryOrders(all);
  const order = options.order === 'asc' ? 'asc' : 'desc';
  const sorted = [...all].sort((a, b) => {
    const ta = Number(a.settledAt) || 0;
    const tb = Number(b.settledAt) || 0;
    return order === 'asc' ? ta - tb : tb - ta;
  });
  const offset = Math.max(0, parseInt(options.offset, 10) || 0);
  const limitVal = parseInt(options.limit, 10);
  const records = Number.isFinite(limitVal) && limitVal > 0
    ? sorted.slice(offset, offset + limitVal)
    : sorted.slice(offset);
  return {
    total: all.length,
    stats,
    records
  };
}

function buildDeliveryOrderRecord(session, payload = {}) {
  const settledAt = Number.isFinite(Number(payload.settledAt)) ? Number(payload.settledAt) : Date.now();
  const id = String(payload.levelId || session?.id || `round-${settledAt}`);
  const allBars = Array.isArray(session?.allBars) ? session.allBars : [];
  const startIdx = Number.isFinite(session?.startIdx) ? session.startIdx : 0;
  const durationBars = Number.isFinite(session?.durationBars) ? session.durationBars : 0;
  const step = Math.max(0, Math.min(durationBars || Number.MAX_SAFE_INTEGER, parseInt(payload.step, 10) || 0));
  const sub5 = Math.max(1, Math.min(48, parseInt(payload.sub5, 10) || 48));
  const endIdx = allBars.length ? Math.min(allBars.length - 1, startIdx + step) : 0;
  const startBar = allBars[startIdx] || null;
  const endBar = allBars[endIdx] || null;

  const rawSummary = payload.summary && typeof payload.summary === 'object' ? payload.summary : {};
  const rawTrades = Array.isArray(payload.trades) ? payload.trades : [];

  // Track standard weighted-average cost independently from diluted cost to compute exact realized PnL
  let heldShares = 0;
  let avgCost = 0;
  let openStep = null;

  if (payload.initialPosition && Number(payload.initialPosition.shares) > 0) {
    const initSh = Number(payload.initialPosition.shares);
    const initPrice = Number(payload.initialPosition.price) || 0;
    const initFee = Number(payload.initialPosition.fee) || 0;
    heldShares = initSh;
    avgCost = initSh > 0 ? (initSh * initPrice + initFee) / initSh : 0;
    openStep = 0;
  }

  let buyCount = 0;
  let sellCount = 0;
  let compliantBuys = 0;
  let violationBuys = 0;

  const enrichedTrades = rawTrades.map((t, idx) => {
    const side = t.side === 'sell' ? 'sell' : 'buy';
    const tStep = Math.max(0, parseInt(t.step, 10) || 0);
    const tSub5 = Math.max(1, Math.min(48, parseInt(t.sub5, 10) || 48));
    const barIdx = allBars.length ? Math.min(allBars.length - 1, startIdx + tStep) : -1;
    const tradeDate = barIdx >= 0 && allBars[barIdx]?.date ? allBars[barIdx].date : (t.date || '');
    const shares = Math.max(0, Math.round(Number(t.shares) || 0));
    const price = roundNum(t.price, 4);
    const amount = roundNum(Number.isFinite(Number(t.amount)) ? Number(t.amount) : shares * price, 2);
    const fee = roundNum(t.fee, 2);
    const borrowed = roundNum(t.borrowed, 2);
    const repaid = roundNum(t.repaid, 2);
    const distMa20Pct = Number.isFinite(Number(t.distMa20Pct)) ? roundNum(t.distMa20Pct, 2) : null;
    const ma20 = Number.isFinite(Number(t.ma20)) ? roundNum(t.ma20, 4) : null;

    const sharesBefore = heldShares;
    const avgCostBefore = heldShares > 0 ? roundNum(avgCost, 4) : 0;
    let realizedPnl = null;
    let realizedPnlPct = null;
    let holdingDays = null;

    if (side === 'buy') {
      buyCount += 1;
      if (distMa20Pct === null || distMa20Pct >= -1.5) compliantBuys += 1;
      else violationBuys += 1;

      if (heldShares <= 0) {
        openStep = tStep;
      }
      const prevVal = heldShares * avgCost;
      const newShares = heldShares + shares;
      avgCost = newShares > 0 ? (prevVal + amount + fee) / newShares : 0;
      heldShares = newShares;
    } else {
      sellCount += 1;
      if (heldShares > 0 && avgCost > 0 && shares > 0) {
        const sellBasis = avgCost * shares;
        const rPnl = (price * shares - fee) - sellBasis;
        realizedPnl = roundNum(rPnl, 2);
        realizedPnlPct = sellBasis > 0 ? roundNum((rPnl / sellBasis) * 100, 2) : 0;
      }
      if (openStep !== null) {
        holdingDays = Math.max(0, tStep - openStep);
      }
      heldShares = Math.max(0, heldShares - shares);
      if (heldShares <= 0) {
        avgCost = 0;
        openStep = null;
      }
    }

    const avgCostAfter = heldShares > 0 ? roundNum(avgCost, 4) : 0;
    let trendTag = '';
    if (side === 'buy') {
      trendTag = distMa20Pct === null ? '' : (distMa20Pct >= -1.5 ? 'right' : 'left');
    } else {
      trendTag = distMa20Pct === null ? '' : (distMa20Pct >= 0 ? 'above_ma20' : 'below_ma20');
    }

    return {
      seq: idx + 1,
      step: tStep,
      sub5: tSub5,
      date: tradeDate,
      clock: String(t.clock || '15:00'),
      period: String(t.period || 'day'),
      side,
      orderType: String(t.orderType || (t.forced ? 'forced' : 'market')),
      shares,
      lots: Math.round(shares / 100),
      price,
      amount,
      fee,
      slippage: roundNum(t.slippage, 2),
      borrowed,
      repaid,
      sharesBefore,
      sharesAfter: Number.isFinite(Number(t.sharesAfter)) ? Math.round(Number(t.sharesAfter)) : heldShares,
      avgCostBefore,
      avgCostAfter,
      costAfter: Number.isFinite(Number(t.costAfter)) ? roundNum(t.costAfter, 4) : avgCostAfter,
      cashAfter: Number.isFinite(Number(t.cashAfter)) ? roundNum(t.cashAfter, 2) : null,
      equityAfter: Number.isFinite(Number(t.equityAfter)) ? roundNum(t.equityAfter, 2) : null,
      positionRatioPct: Number.isFinite(Number(t.positionRatioPct)) ? roundNum(t.positionRatioPct, 1) : null,
      realizedPnl,
      realizedPnlPct,
      holdingDays,
      ma20,
      distMa20Pct,
      trendTag,
      forced: !!t.forced
    };
  });

  const retPct = roundNum(rawSummary.retPct, 4);
  const holdRetPct = roundNum(rawSummary.holdRetPct, 4);

  return {
    id,
    settledAt,
    settledTime: formatLocalTimestamp(settledAt),
    market: session?.market || payload.market || 'a',
    mode: session?.mode || payload.mode || 'random',
    duration: session?.duration || payload.duration || '6m',
    fq: session?.fq || payload.fq || 'qfq',
    difficulty: session?.difficulty || payload.difficulty || 'full',
    leverage: Number(session?.leverage || payload.leverage || 1),
    synthetic: !!(session?.synthetic ?? payload.synthetic),
    stock: {
      code: session?.stock?.code || '',
      name: session?.stock?.name || '',
      limitPct: Number(session?.stock?.limitPct || payload.limitPct || 10)
    },
    periodRange: {
      startDate: startBar?.date || '',
      endDate: endBar?.date || '',
      startIdx,
      step,
      totalSteps: durationBars,
      sub5,
      clock: String(payload.clock || '15:00')
    },
    shape: String(payload.shape || ''),
    summary: {
      initialCash: roundNum(rawSummary.initialCash ?? session?.initialCash ?? 500000, 2),
      finalTotal: roundNum(rawSummary.finalTotal, 2),
      cashEnd: roundNum(rawSummary.cashEnd, 2),
      sharesEnd: Math.max(0, Math.round(Number(rawSummary.sharesEnd) || 0)),
      costPriceEnd: roundNum(rawSummary.costPriceEnd, 4),
      pnl: roundNum(rawSummary.pnl, 2),
      retPct,
      holdRetPct,
      alphaPct: roundNum(retPct - holdRetPct, 4),
      startRefPrice: roundNum(rawSummary.startRefPrice ?? startBar?.close ?? 0, 4),
      endPrice: roundNum(rawSummary.endPrice ?? endBar?.close ?? 0, 4),
      totalFee: roundNum(rawSummary.totalFee, 2),
      totalSlippage: roundNum(rawSummary.totalSlippage, 2),
      slippagePct: roundNum(rawSummary.slippagePct ?? session?.slippagePct ?? 0, 2),
      totalInterest: roundNum(rawSummary.totalInterest, 2),
      liquidated: !!rawSummary.liquidated,
      tradeCount: enrichedTrades.length,
      buyCount,
      sellCount,
      compliantBuys,
      violationBuys
    },
    trades: enrichedTrades
  };
}

function appendDeliveryOrder(record) {
  if (!record || !record.id) {
    return { ok: false, error: '无效的交割单记录' };
  }
  ensureDataDir();
  const existing = readAllDeliveryOrdersRaw();
  if (existing.some(r => r.id === record.id)) {
    return { ok: true, id: record.id, duplicate: true, total: existing.length };
  }
  try {
    fs.appendFileSync(DELIVERY_ORDERS_PATH, `${JSON.stringify(record)}\n`, 'utf8');
    return { ok: true, id: record.id, duplicate: false, total: existing.length + 1 };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function csvEscape(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const TREND_TAG_ZH = {
  right: '顺势右侧',
  left: '逆势左侧',
  above_ma20: 'MA20上方',
  below_ma20: 'MA20下方'
};

function exportDeliveryOrdersCsv(records) {
  const headers = [
    '归档ID', '结算时间', '市场', '模式', '杠杆', '标的代码', '标的名称',
    '行情起止', '行情形态', '本关收益率(%)', '躺平基准(%)', '超额Alpha(%)',
    '本关盈亏(元)', '本关手续费(元)', '本关利息(元)', '成交序号', '成交日期',
    '成交时刻', '周期', '方向', '委托方式', '成交价', '股数', '手数',
    '成交额(元)', '单笔手续费(元)', '成交后持仓(股)', '成交后仓位(%)',
    '摊薄成本', '加权成本', 'MA20偏离(%)', '顺逆势标签', '持仓天数',
    '单笔实现盈亏(元)', '单笔实现盈亏(%)', '是否强平'
  ];

  const rows = [headers.map(csvEscape).join(',')];

  for (const r of records || []) {
    const s = r.summary || {};
    const pr = r.periodRange || {};
    const st = r.stock || {};
    const dateSpan = pr.startDate && pr.endDate ? `${pr.startDate}~${pr.endDate}` : '';
    const baseCols = [
      r.id || '',
      r.settledTime || '',
      r.market === 'hk' ? '港股' : 'A股',
      r.mode || '',
      `${r.leverage || 1}x`,
      st.code || '',
      st.name || '',
      dateSpan,
      r.shape || '',
      s.retPct ?? '',
      s.holdRetPct ?? '',
      s.alphaPct ?? '',
      s.pnl ?? '',
      s.totalFee ?? '',
      s.totalInterest ?? ''
    ];

    const trades = Array.isArray(r.trades) ? r.trades : [];
    if (trades.length === 0) {
      rows.push([
        ...baseCols,
        0, pr.endDate || '', pr.clock || '', 'day', '空仓', '',
        '', 0, 0, 0, 0, s.sharesEnd ?? 0, 0, '', '', '', '', '', '', '', '否'
      ].map(csvEscape).join(','));
      continue;
    }

    for (const t of trades) {
      rows.push([
        ...baseCols,
        t.seq ?? '',
        t.date || '',
        t.clock || '',
        t.period || 'day',
        t.forced ? '强平卖出' : (t.side === 'buy' ? '买入' : '卖出'),
        t.orderType === 'limit' ? '限价' : (t.forced ? '风控强平' : '市价'),
        t.price ?? '',
        t.shares ?? '',
        t.lots ?? '',
        t.amount ?? '',
        t.fee ?? '',
        t.sharesAfter ?? '',
        t.positionRatioPct ?? '',
        t.costAfter ?? '',
        t.avgCostAfter ?? '',
        t.distMa20Pct ?? '',
        TREND_TAG_ZH[t.trendTag] || t.trendTag || '',
        t.holdingDays ?? '',
        t.realizedPnl ?? '',
        t.realizedPnlPct ?? '',
        t.forced ? '是' : '否'
      ].map(csvEscape).join(','));
    }
  }

  return '\uFEFF' + rows.join('\r\n');
}

function loadQuantConfig() {
  const data = safeReadJson(QUANT_CONFIG_PATH, null);
  return data && typeof data === 'object' ? data : null;
}

function saveQuantConfig(config) {
  if (!config || typeof config !== 'object') return null;
  const payload = { ...config, updatedAt: Date.now() };
  safeWriteJson(QUANT_CONFIG_PATH, payload);
  return payload;
}

module.exports = {
  loadProfile,
  saveProfile,
  appendStatRecord,
  loadActiveSession,
  saveActiveSession,
  clearActiveSession,
  loadDeliveryOrders,
  buildDeliveryOrderRecord,
  appendDeliveryOrder,
  exportDeliveryOrdersCsv,
  loadQuantConfig,
  saveQuantConfig
};
