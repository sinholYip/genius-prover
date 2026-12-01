'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getMarketPool } = require('./stockPool');

const CACHE_DIR = path.join(__dirname, '..', '.cache', 'klines');
const MEM_CACHE = new Map();
const MEM_CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

const DURATION_BARS = {
  '1m': 20,
  '3m': 60,
  '6m': 120,
  '1y': 240,
  '2y': 480,
  '3y': 720
};

const PRE_CONTEXT_BARS = 140; // Enough warm-up for Yellow Line (MA114), MA60, MACD, BOLL
const FUTURE_REVIEW_BARS = 35; // Unseen future bars revealed on settlement mini-chart

function ensureCacheDir() {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  } catch {
    // ignore
  }
}

const CACHE_VERSION = 2;
const SYNC_META_FILE = path.join(CACHE_DIR, '_sync_meta.json');
const DISK_CACHED_KEYS = new Set();
let latestSyncedDate = '';
let consecutiveNetFails = 0;
let onlineCooldownUntil = 0;
let autoSyncRunning = false;

function todayDateStr() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function updateLatestDate(d) {
  if (typeof d === 'string' && d.length >= 10 && (!latestSyncedDate || d > latestSyncedDate)) {
    latestSyncedDate = d;
  }
}

function canTryOnline() {
  return Date.now() >= onlineCooldownUntil;
}

function writeJsonAtomic(filePath, obj) {
  ensureCacheDir();
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function loadSyncMeta() {
  try {
    const raw = fs.readFileSync(SYNC_META_FILE, 'utf8');
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

(function initCacheMeta() {
  ensureCacheDir();
  try {
    const files = fs.readdirSync(CACHE_DIR);
    for (const f of files) {
      if (!f.endsWith('.json') || f.startsWith('_')) continue;
      DISK_CACHED_KEYS.add(f.slice(0, -5));
    }
  } catch {
    // ignore
  }
  const meta = loadSyncMeta();
  if (meta.latestDate) updateLatestDate(meta.latestDate);
})();

function getCacheStats() {
  ensureCacheDir();
  let cachedCount = 0;
  try {
    cachedCount = fs.readdirSync(CACHE_DIR).filter(f => f.endsWith('.json') && !f.startsWith('_')).length;
  } catch {
    // ignore
  }
  return { cachedCount, latestDate: latestSyncedDate };
}

function parseEastmoneyKlines(klines, market) {
  const bars = [];
  for (let i = 0; i < klines.length; i++) {
    const parts = klines[i].split(',');
    if (parts.length < 7) continue;
    const date = parts[0];
    const open = parseFloat(parts[1]);
    const close = parseFloat(parts[2]);
    const high = parseFloat(parts[3]);
    const low = parseFloat(parts[4]);
    let vol = parseFloat(parts[5]);
    const amount = parseFloat(parts[6]);
    const pctChg = parts[8] !== undefined ? parseFloat(parts[8]) : (i > 0 && bars[bars.length - 1].close > 0 ? ((close - bars[bars.length - 1].close) / bars[bars.length - 1].close) * 100 : 0);
    const turnoverRaw = parts[10] !== undefined ? parseFloat(parts[10]) : NaN;

    if (!Number.isFinite(open) || !Number.isFinite(close) || close <= 0 || high <= 0 || low <= 0) continue;
    const volShares = market === 'a' ? vol * 100 : vol;
    bars.push({
      date,
      open: +open.toFixed(3),
      high: +high.toFixed(3),
      low: +low.toFixed(3),
      close: +close.toFixed(3),
      vol: Math.max(0, Math.round(volShares)),
      amount: Math.max(0, Math.round(Number.isFinite(amount) ? amount : volShares * close)),
      pctChg: Number.isFinite(pctChg) ? +pctChg.toFixed(2) : 0,
      turnover: Number.isFinite(turnoverRaw) ? +Math.max(0, turnoverRaw).toFixed(2) : 0
    });
  }
  if (bars.length) {
    const d = bars[bars.length - 1].date;
    if (!latestSyncedDate || d > latestSyncedDate) latestSyncedDate = d;
  }
  return bars;
}

async function fetchFromEastmoney(stock, fq) {
  const fqt = fq === 'hfq' ? 2 : 1;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${stock.secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=${fqt}&end=20500101&lmt=1500`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(4000)
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const json = await resp.json();
  const klines = json?.data?.klines;
  if (!Array.isArray(klines) || klines.length < 180) {
    throw new Error('Insufficient klines');
  }
  const bars = parseEastmoneyKlines(klines, stock.market);
  return {
    version: CACHE_VERSION,
    name: json?.data?.name || stock.name,
    latestDate: bars[bars.length - 1]?.date || '',
    bars
  };
}

async function fetchFromTencent(stock, fq) {
  const prefix = stock.market === 'hk' ? 'hk' : (stock.secid.startsWith('1.') ? 'sh' : 'sz');
  const symbol = `${prefix}${stock.code}`;
  const fqParam = fq === 'hfq' ? 'hfq' : 'qfq';
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,1200,${fqParam}`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(4000)
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const json = await resp.json();
  const node = json?.data?.[symbol];
  if (!node) throw new Error('No Tencent data');
  const raw = node[`${fqParam}day`] || node.day;
  if (!Array.isArray(raw) || raw.length < 180) throw new Error('Insufficient Tencent klines');
  const bars = [];
  let prevClose = null;
  for (const row of raw) {
    const date = row[0];
    const open = parseFloat(row[1]);
    const close = parseFloat(row[2]);
    const high = parseFloat(row[3]);
    const low = parseFloat(row[4]);
    const volRaw = parseFloat(row[5]);
    if (!Number.isFinite(open) || !Number.isFinite(close) || close <= 0) continue;
    const volShares = stock.market === 'a' ? volRaw * 100 : volRaw;
    const pctChg = prevClose ? ((close - prevClose) / prevClose) * 100 : 0;
    bars.push({
      date,
      open: +open.toFixed(3),
      high: +high.toFixed(3),
      low: +low.toFixed(3),
      close: +close.toFixed(3),
      vol: Math.max(0, Math.round(volShares)),
      amount: Math.round(volShares * close),
      pctChg: +pctChg.toFixed(2),
      turnover: 0
    });
    prevClose = close;
  }
  return { version: CACHE_VERSION, name: stock.name, latestDate: bars[bars.length - 1]?.date || '', bars };
}

function readDiskCache(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && parsed.version === CACHE_VERSION && Array.isArray(parsed.bars) && parsed.bars.length >= 180) {
      if (parsed.latestDate) updateLatestDate(parsed.latestDate);
      return parsed;
    }
  } catch {
    // cache miss or invalid
  }
  return null;
}

async function getDailyHistory(stock, fq, options = {}) {
  const { allowOnlineRefresh = true, forceRefresh = false } = options;
  const cacheKey = `${stock.secid}_${fq}`;
  const safeKey = cacheKey.replace(/[^a-zA-Z0-9._-]/g, '_');
  const today = todayDateStr();

  const mem = MEM_CACHE.get(cacheKey);
  if (
    mem &&
    !forceRefresh &&
    Date.now() - mem.ts < MEM_CACHE_TTL_MS &&
    (mem.data.fetchedDate === today || !allowOnlineRefresh || !canTryOnline())
  ) {
    return mem.data;
  }

  ensureCacheDir();
  const filePath = path.join(CACHE_DIR, `${safeKey}.json`);
  const local = readDiskCache(filePath);

  // Default: when connected to network, prioritize online refresh once per trading day and persist to disk
  if (allowOnlineRefresh && canTryOnline() && (forceRefresh || !local || local.fetchedDate !== today)) {
    let online = null;
    try {
      online = await fetchFromEastmoney(stock, fq);
    } catch {
      try {
        online = await fetchFromTencent(stock, fq);
      } catch {
        online = null;
      }
    }

    if (online && online.bars.length >= 180) {
      online.fetchedDate = today;
      consecutiveNetFails = 0;
      updateLatestDate(online.latestDate);
      MEM_CACHE.set(cacheKey, { ts: Date.now(), data: online });
      DISK_CACHED_KEYS.add(safeKey);
      writeJsonAtomic(filePath, online);
      return online;
    }

    consecutiveNetFails++;
    if (consecutiveNetFails >= 2) {
      onlineCooldownUntil = Date.now() + 60 * 1000;
    }
  }

  if (local) {
    MEM_CACHE.set(cacheKey, { ts: Date.now(), data: local });
    return local;
  }
  return mem ? mem.data : null;
}

// ---------- Technical helpers for mode matching ----------
function calcEMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  let ema = values[0];
  out[0] = ema;
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcWhiteLine(bars) {
  const closes = bars.map(b => b.close);
  return calcEMA(calcEMA(closes, 10), 10);
}

function scoreWindowForMode(bars, startIdx, durationBars, mode) {
  const endIdx = startIdx + durationBars - 1;
  const slice = bars.slice(startIdx, endIdx + 1);
  if (slice.length < durationBars) return -1;

  const firstClose = slice[0].close;
  const lastClose = slice[slice.length - 1].close;
  if (firstClose <= 0.1) return -1;

  let maxH = -Infinity;
  let minL = Infinity;
  let maxIdx = 0;
  let minIdx = 0;
  let sumAbsMove = 0;

  for (let i = 0; i < slice.length; i++) {
    if (slice[i].high > maxH) { maxH = slice[i].high; maxIdx = i; }
    if (slice[i].low < minL) { minL = slice[i].low; minIdx = i; }
    if (i > 0) sumAbsMove += Math.abs(slice[i].close - slice[i - 1].close);
  }

  const netRet = (lastClose - firstClose) / firstClose;
  const maxGain = (maxH - firstClose) / firstClose;
  const maxDrawdownFromPeak = maxH > 0 ? (maxH - lastClose) / maxH : 0;
  const swing = (maxH - minL) / minL;
  const efficiency = sumAbsMove > 0 ? Math.abs(lastClose - firstClose) / sumAbsMove : 0;

  if (mode === 'random') {
    return 1 + Math.random();
  }

  if (mode === 'trend') {
    // Strong directional move (prefer uptrend or clean trend)
    if (Math.abs(netRet) >= 0.25 && efficiency >= 0.16) {
      return (netRet > 0 ? 2 : 1) + Math.abs(netRet) * 2 + efficiency * 3;
    }
    return -1;
  }

  if (mode === 'range') {
    // Box oscillation: small net change, healthy swing, multiple reversals
    if (Math.abs(netRet) <= 0.14 && swing >= 0.18 && swing <= 0.65 && efficiency <= 0.12) {
      return 3 - Math.abs(netRet) * 10 + swing;
    }
    return -1;
  }

  if (mode === 'trap') {
    // Bull trap / pump & dump: rallies significantly then gives back most/all gains
    if (maxGain >= 0.18 && maxIdx >= Math.floor(durationBars * 0.15) && maxIdx <= Math.floor(durationBars * 0.8) && maxDrawdownFromPeak >= 0.18 && netRet < maxGain * 0.4) {
      return 2 + maxGain + maxDrawdownFromPeak * 3;
    }
    return -1;
  }

  if (mode === 'sellwave') {
    // Main uptrend wave starting right before takeoff!
    // Look for a strong surge (+40% or more) with peak in the middle/second half
    const peakGain = (maxH - firstClose) / firstClose;
    if (peakGain >= 0.42 && maxIdx >= Math.floor(durationBars * 0.35) && minL >= firstClose * 0.82) {
      return 2 + peakGain * 3;
    }
    return -1;
  }

  if (mode === 'pattern') {
    // Double bottom / V-reversal / Platform breakout
    const isVReversal = minIdx >= Math.floor(durationBars * 0.2) && minIdx <= Math.floor(durationBars * 0.65)
      && (firstClose - minL) / firstClose >= 0.12
      && (lastClose - minL) / minL >= 0.25;
    // Platform breakout: first half quiet, second half strong breakout
    const mid = Math.floor(durationBars * 0.5);
    const firstHalfH = Math.max(...slice.slice(0, mid).map(b => b.high));
    const firstHalfL = Math.min(...slice.slice(0, mid).map(b => b.low));
    const firstHalfRange = (firstHalfH - firstHalfL) / firstHalfL;
    const isBreakout = firstHalfRange <= 0.24 && (maxH - firstHalfH) / firstHalfH >= 0.20;
    if (isVReversal || isBreakout) {
      return 3 + swing;
    }
    return -1;
  }

  return 1;
}

// High-realism offline fallback generator if network is down
function generateSyntheticLevel(market, durationBars, mode) {
  const totalBars = PRE_CONTEXT_BARS + durationBars + FUTURE_REVIEW_BARS;
  const seed = Math.floor(Math.random() * 1e9);
  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const randn = () => {
    const u = Math.max(1e-6, rand());
    const v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  let price = +(8 + rand() * 45).toFixed(2);
  const bars = [];
  const startDate = new Date(2021, Math.floor(rand() * 12), 4);
  const limitPct = market === 'hk' ? null : 10;

  for (let i = 0; i < totalBars; i++) {
    startDate.setDate(startDate.getDate() + 1);
    while (startDate.getDay() === 0 || startDate.getDay() === 6) {
      startDate.setDate(startDate.getDate() + 1);
    }

    let drift = 0.0003;
    let vola = 0.022;
    const rel = i - PRE_CONTEXT_BARS;
    if (rel >= 0 && rel < durationBars) {
      const p = rel / durationBars;
      if (mode === 'trend') { drift = 0.0045; vola = 0.024; }
      else if (mode === 'range') { drift = Math.sin(p * Math.PI * 5) * 0.006; vola = 0.02; }
      else if (mode === 'trap') { drift = p < 0.45 ? 0.0065 : -0.0075; vola = 0.026; }
      else if (mode === 'sellwave') { drift = p < 0.7 ? 0.0085 : -0.005; vola = 0.028; }
      else if (mode === 'pattern') { drift = p < 0.4 ? -0.004 : 0.007; vola = 0.024; }
    }

    const prevClose = price;
    let ret = drift + randn() * vola;
    if (limitPct) {
      ret = Math.max(-limitPct / 100, Math.min(limitPct / 100, ret));
    }
    const open = +(prevClose * (1 + randn() * 0.006)).toFixed(2);
    const close = Math.max(0.5, +(prevClose * (1 + ret)).toFixed(2));
    const upper = Math.abs(randn()) * vola * 0.65;
    const lower = Math.abs(randn()) * vola * 0.65;
    let high = +(Math.max(open, close) * (1 + upper)).toFixed(2);
    let low = Math.max(0.4, +(Math.min(open, close) * (1 - lower)).toFixed(2));
    if (limitPct) {
      const upCap = +(prevClose * (1 + limitPct / 100)).toFixed(2);
      const dnCap = +(prevClose * (1 - limitPct / 100)).toFixed(2);
      high = Math.min(high, upCap);
      low = Math.max(low, dnCap);
    }
    const baseVol = 6000000 + rand() * 8000000;
    const vol = Math.round(baseVol * (0.6 + Math.abs(ret) * 28) * (0.7 + rand() * 0.6));
    const amount = Math.round(vol * ((open + close + high + low) / 4));
    const pctChg = +(((close - prevClose) / prevClose) * 100).toFixed(2);
    const yyyy = startDate.getFullYear();
    const mm = String(startDate.getMonth() + 1).padStart(2, '0');
    const dd = String(startDate.getDate()).padStart(2, '0');

    const turnover = +(0.6 + Math.abs(ret) * 45 + rand() * 2.5).toFixed(2);
    bars.push({ date: `${yyyy}-${mm}-${dd}`, open, high, low, close, vol, amount, pctChg, turnover });
    price = close;
  }

  return {
    stock: {
      code: market === 'hk' ? '09901' : '600888',
      name: market === 'hk' ? '模拟港股样本' : '模拟A股样本',
      market,
      limitPct
    },
    bars,
    startIdx: PRE_CONTEXT_BARS,
    durationBars,
    synthetic: true
  };
}

function classifyMarketShape(slice) {
  if (!slice || slice.length < 5) return '震荡行情（箱体）';
  const first = slice[0].close;
  const last = slice[slice.length - 1].close;
  let maxH = -Infinity, minL = Infinity, maxIdx = 0, minIdx = 0;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i].high > maxH) { maxH = slice[i].high; maxIdx = i; }
    if (slice[i].low < minL) { minL = slice[i].low; minIdx = i; }
  }
  const netRet = (last - first) / first;
  const maxGain = (maxH - first) / first;
  const ddFromPeak = (maxH - last) / maxH;
  const dropToMin = (first - minL) / first;
  const reboundFromMin = (last - minL) / minL;

  if (maxGain >= 0.45 && netRet >= 0.25) return '主升浪单边上涨行情';
  if (netRet >= 0.20) return '单边上升趋势行情';
  if (netRet <= -0.20) return '单边下跌趋势行情';
  if (maxGain >= 0.20 && ddFromPeak >= 0.18 && maxIdx < slice.length * 0.85) return '冲高回落 / 假突破陷阱行情';
  if (dropToMin >= 0.14 && reboundFromMin >= 0.22 && minIdx > slice.length * 0.15 && minIdx < slice.length * 0.75) return 'V型反转 / 探底回升行情';
  return '震荡行情（箱体）';
}

// Pick a real stock and slice matching the requested mode & duration
async function createLevelData({ market = 'a', duration = '6m', fq = 'qfq', mode = 'random' }) {
  const durationBars = DURATION_BARS[duration] || 120;
  const minNeeded = PRE_CONTEXT_BARS + durationBars + 25;
  const pool = [...getMarketPool(market)];

  const cachedCands = [];
  const otherCands = [];
  for (const s of pool) {
    const safeKey = `${s.secid}_${fq}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    if (DISK_CACHED_KEYS.has(safeKey)) cachedCands.push(s);
    else otherCands.push(s);
  }

  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  };
  shuffle(cachedCands);
  shuffle(otherCands);

  // Offline: prioritize local cached stocks first; Online: prioritize cached + mix in fresh pool stocks
  let candidates;
  if (!canTryOnline()) {
    candidates = [...cachedCands, ...otherCands];
  } else {
    candidates = [];
    let ci = 0;
    let oi = 0;
    while (ci < cachedCands.length || oi < otherCands.length) {
      if (ci < cachedCands.length) candidates.push(cachedCands[ci++]);
      if (ci < cachedCands.length) candidates.push(cachedCands[ci++]);
      if (oi < otherCands.length) candidates.push(otherCands[oi++]);
    }
  }

  let bestMatch = null;
  let fallbackMatch = null;
  const maxAttempts = mode === 'random' ? 6 : 16;
  let onlineRefreshBudget = 4;
  const today = todayDateStr();

  for (let attempt = 0; attempt < Math.min(maxAttempts, candidates.length); attempt++) {
    const stock = candidates[attempt];
    const cacheKey = `${stock.secid}_${fq}`;
    const prev = MEM_CACHE.get(cacheKey);
    const needRefresh = !prev || prev.data.fetchedDate !== today;
    const allowOnlineRefresh = onlineRefreshBudget > 0;
    const hist = await getDailyHistory(stock, fq, { allowOnlineRefresh });
    if (allowOnlineRefresh && needRefresh && hist && hist.fetchedDate === today) {
      onlineRefreshBudget--;
    }
    if (!hist || hist.bars.length < minNeeded) continue;

    const allBars = hist.bars;
    const minStart = PRE_CONTEXT_BARS;
    const maxStart = allBars.length - durationBars - 20;
    if (maxStart <= minStart) continue;

    // Sample candidate start indices within this stock
    const sampleCount = mode === 'random' ? 3 : 24;
    for (let s = 0; s < sampleCount; s++) {
      const startIdx = minStart + Math.floor(Math.random() * (maxStart - minStart + 1));
      const score = scoreWindowForMode(allBars, startIdx, durationBars, mode);

      if (!fallbackMatch) {
        fallbackMatch = { stock: { ...stock, name: hist.name || stock.name }, allBars, startIdx, score: 0 };
      }

      if (score > 0 && (!bestMatch || score > bestMatch.score)) {
        bestMatch = { stock: { ...stock, name: hist.name || stock.name }, allBars, startIdx, score };
      }
    }

    // Stop early once we have a strong match
    if (bestMatch && (mode === 'random' || bestMatch.score >= 3.2)) {
      break;
    }
  }

  const chosen = bestMatch || fallbackMatch;
  if (!chosen) {
    return generateSyntheticLevel(market, durationBars, mode);
  }

  const sliceStart = Math.max(0, chosen.startIdx - PRE_CONTEXT_BARS);
  const sliceEnd = Math.min(chosen.allBars.length, chosen.startIdx + durationBars + FUTURE_REVIEW_BARS);
  const bars = chosen.allBars.slice(sliceStart, sliceEnd);
  const relStartIdx = chosen.startIdx - sliceStart;

  return {
    stock: chosen.stock,
    bars,
    startIdx: relStartIdx,
    durationBars,
    synthetic: false
  };
}

// ---------- Unified 5-Minute Master Timeline & Multi-Period Aggregation ----------
// Every trading day has 48 canonical 5-minute bars (09:35..11:30 & 13:05..15:00)
// whose aggregation strictly equals the exact real daily OHLCV.
// All timeframes (5m, 15m, 30m, 60m, day, week, month) derive from this single
// timeline at cursor (dayIdx, sub5), guaranteeing 100% live price & bar sync.

const SUB5_PER_DAY = 48;

function sub5ToClock(sub5) {
  const s = Math.max(1, Math.min(SUB5_PER_DAY, sub5));
  let totalMin;
  if (s <= 24) {
    totalMin = 9 * 60 + 30 + s * 5; // 09:35 .. 11:30
  } else {
    totalMin = 13 * 60 + (s - 24) * 5; // 13:05 .. 15:00
  }
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function getWeekKey(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

// Precompute U-shaped intraday volume weights for 48 five-minute bars
const VOL_WEIGHTS_48 = (() => {
  const w = [];
  let sum = 0;
  for (let k = 0; k < SUB5_PER_DAY; k++) {
    const t = k / (SUB5_PER_DAY - 1);
    // Higher volume at open (09:35), lunch reopen (13:05), and close (15:00)
    const uShape = 1.65 - 2.2 * t * (1 - t);
    const lunchBump = (k === 24 || k === 25) ? 0.35 : 0;
    const val = uShape + lunchBump;
    w.push(val);
    sum += val;
  }
  return w.map(v => v / sum);
})();

// Deterministic canonical 48x 5-minute bars for one daily bar
function getCanonical5mForDay(dayBar, dayIdx, prevDayClose, seedStr, cacheMap) {
  if (cacheMap && cacheMap.has(dayIdx)) {
    return cacheMap.get(dayIdx);
  }

  const N = SUB5_PER_DAY;
  // Deterministic PRNG seeded by session + day date
  const digest = crypto.createHash('sha256').update(`${seedStr}_${dayBar.date}_5m`).digest();
  let s = digest.readUInt32BE(0) || 123456789;
  const nextRand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  // Pick sub-bar indices where exact daily high and low occur
  let hiPos = Math.floor(nextRand() * N);
  let loPos = Math.floor(nextRand() * N);
  if (hiPos === loPos) loPos = (hiPos + 5 + Math.floor(nextRand() * 20)) % N;

  const anchors = [{ idx: 0, val: dayBar.open }];
  if (hiPos < loPos) {
    anchors.push({ idx: hiPos, val: dayBar.high });
    anchors.push({ idx: loPos, val: dayBar.low });
  } else {
    anchors.push({ idx: loPos, val: dayBar.low });
    anchors.push({ idx: hiPos, val: dayBar.high });
  }
  anchors.push({ idx: N, val: dayBar.close });

  const spanHL = Math.max(0.001, dayBar.high - dayBar.low);
  const points = new Array(N + 1);
  points[0] = dayBar.open;
  points[N] = dayBar.close;

  // Build smooth brownian-bridge path hitting exact O, H, L, C
  for (let k = 1; k < N; k++) {
    let left = anchors[0];
    let right = anchors[anchors.length - 1];
    for (let a = 0; a < anchors.length - 1; a++) {
      if (k >= anchors[a].idx && k <= anchors[a + 1].idx) {
        left = anchors[a];
        right = anchors[a + 1];
        break;
      }
    }
    if (k === left.idx) {
      points[k] = left.val;
    } else if (k === right.idx) {
      points[k] = right.val;
    } else {
      const segLen = Math.max(1, right.idx - left.idx);
      const frac = (k - left.idx) / segLen;
      const base = left.val + (right.val - left.val) * frac;
      // Bridge envelope vanishes at anchors
      const bridgeEnv = Math.sin(frac * Math.PI);
      const jitter = (nextRand() - 0.5) * spanHL * 0.28 * bridgeEnv;
      points[k] = Math.max(dayBar.low, Math.min(dayBar.high, base + jitter));
    }
  }

  // Distribute volume & amount to sum exactly to daily vol/amount
  const rawW = VOL_WEIGHTS_48.map(w => w * (0.7 + nextRand() * 0.6));
  const wSum = rawW.reduce((a, b) => a + b, 0);

  const out = new Array(N);
  let accVol = 0;
  let accAmt = 0;
  let accTurn = 0;
  const dayTurn = Number.isFinite(dayBar.turnover) ? dayBar.turnover : 0;
  let prevClose = prevDayClose > 0 ? prevDayClose : dayBar.open;

  for (let k = 0; k < N; k++) {
    const o = points[k];
    const c = points[k + 1];
    let h = Math.max(o, c) + nextRand() * Math.min(spanHL * 0.12, Math.max(0, dayBar.high - Math.max(o, c)));
    let l = Math.min(o, c) - nextRand() * Math.min(spanHL * 0.12, Math.max(0, Math.min(o, c) - dayBar.low));
    if (k === hiPos) h = dayBar.high;
    if (k === loPos) l = dayBar.low;
    h = Math.min(dayBar.high, Math.max(h, o, c));
    l = Math.max(dayBar.low, Math.min(l, o, c));

    const v = k === N - 1 ? Math.max(0, dayBar.vol - accVol) : Math.round(dayBar.vol * (rawW[k] / wSum));
    const amt = k === N - 1 ? Math.max(0, dayBar.amount - accAmt) : Math.round(dayBar.amount * (rawW[k] / wSum));
    const turn = k === N - 1 ? +Math.max(0, dayTurn - accTurn).toFixed(3) : +(dayTurn * (rawW[k] / wSum)).toFixed(3);
    accVol += v;
    accAmt += amt;
    accTurn += turn;

    const pct = prevClose > 0 ? +(((c - prevClose) / prevClose) * 100).toFixed(2) : 0;
    const sub5 = k + 1;

    out[k] = {
      date: `${dayBar.date} ${sub5ToClock(sub5)}`,
      clock: sub5ToClock(sub5),
      dayIdx,
      sub5Start: sub5,
      sub5End: sub5,
      open: +o.toFixed(3),
      high: +h.toFixed(3),
      low: +l.toFixed(3),
      close: +c.toFixed(3),
      vol: v,
      amount: amt,
      pctChg: pct,
      turnover: turn
    };
    prevClose = c;
  }

  if (cacheMap) cacheMap.set(dayIdx, out);
  return out;
}

// Build live daily bars up to exact cursor (dayIdx, sub5)
function buildSyncedDailyBars(allBars, curDayIdx, sub5, seedStr, cacheMap) {
  const clampedIdx = Math.max(0, Math.min(allBars.length - 1, curDayIdx));
  const clampedSub = Math.max(1, Math.min(SUB5_PER_DAY, sub5));
  const fullPrefix = allBars.slice(0, clampedIdx).map((b, i) => ({
    ...b,
    dayIdx: i,
    dayStartIdx: i,
    dayEndIdx: i,
    sub5Start: 1,
    sub5End: SUB5_PER_DAY,
    clock: '15:00'
  }));

  const curFull = allBars[clampedIdx];
  if (clampedSub >= SUB5_PER_DAY) {
    fullPrefix.push({
      ...curFull,
      dayIdx: clampedIdx,
      dayStartIdx: clampedIdx,
      dayEndIdx: clampedIdx,
      sub5Start: 1,
      sub5End: SUB5_PER_DAY,
      clock: '15:00'
    });
    return fullPrefix;
  }

  // Partial current day aggregated from canonical 5m[0 .. clampedSub - 1]
  const prevClose = clampedIdx > 0 ? allBars[clampedIdx - 1].close : curFull.open;
  const subBars = getCanonical5mForDay(curFull, clampedIdx, prevClose, seedStr, cacheMap);
  const partialSlice = subBars.slice(0, clampedSub);

  let hi = -Infinity;
  let lo = Infinity;
  let vol = 0;
  let amt = 0;
  let turn = 0;
  for (const sb of partialSlice) {
    if (sb.high > hi) hi = sb.high;
    if (sb.low < lo) lo = sb.low;
    vol += sb.vol;
    amt += sb.amount;
    turn += sb.turnover || 0;
  }
  const open = partialSlice[0].open;
  const close = partialSlice[partialSlice.length - 1].close;
  const pctChg = prevClose > 0 ? +(((close - prevClose) / prevClose) * 100).toFixed(2) : 0;

  fullPrefix.push({
    date: curFull.date,
    clock: sub5ToClock(clampedSub),
    dayIdx: clampedIdx,
    dayStartIdx: clampedIdx,
    dayEndIdx: clampedIdx,
    sub5Start: 1,
    sub5End: clampedSub,
    open,
    high: hi,
    low: lo,
    close,
    vol,
    amount: amt,
    pctChg,
    turnover: +turn.toFixed(2)
  });

  return fullPrefix;
}

function aggregateByPeriod(dailyBars, period) {
  if (period === 'day') return dailyBars;
  const groups = [];
  let curKey = null;
  let cur = null;

  for (let i = 0; i < dailyBars.length; i++) {
    const b = dailyBars[i];
    const key = period === 'week' ? getWeekKey(b.date) : b.date.slice(0, 7);
    if (key !== curKey) {
      if (cur) groups.push(cur);
      curKey = key;
      cur = {
        date: b.date,
        clock: b.clock || '15:00',
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        vol: b.vol,
        amount: b.amount,
        turnover: b.turnover || 0,
        pctChg: 0,
        dayStartIdx: b.dayIdx !== undefined ? b.dayIdx : i,
        dayEndIdx: b.dayIdx !== undefined ? b.dayIdx : i,
        sub5Start: 1,
        sub5End: b.sub5End || SUB5_PER_DAY
      };
    } else {
      cur.date = b.date;
      cur.clock = b.clock || '15:00';
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.vol += b.vol;
      cur.amount += b.amount;
      cur.turnover = +((cur.turnover || 0) + (b.turnover || 0)).toFixed(2);
      cur.dayEndIdx = b.dayIdx !== undefined ? b.dayIdx : i;
      cur.sub5End = b.sub5End || SUB5_PER_DAY;
    }
  }
  if (cur) groups.push(cur);

  for (let i = 0; i < groups.length; i++) {
    const prev = i > 0 ? groups[i - 1].close : groups[i].open;
    groups[i].pctChg = prev > 0 ? +(((groups[i].close - prev) / prev) * 100).toFixed(2) : 0;
  }
  return groups;
}

// Aggregate canonical 5-minute bars into min5 / min15 / min30 / min60 up to exact (curDayIdx, sub5)
// Anchored to sessionStartIdx so each +1 trading day strictly appends +48 / +16 / +8 / +4 bars without sliding away!
function buildSyncedIntradayBars(allBars, curDayIdx, sub5, period, seedStr, cacheMap, sessionStartIdx = null) {
  const groupSizeMap = { min5: 1, min15: 3, min30: 6, min60: 12 };
  const preDaysMap = { min5: 5, min15: 14, min30: 24, min60: 49 };
  const maxTotalDaysMap = { min5: 30, min15: 75, min30: 140, min60: 260 };
  const groupSize = groupSizeMap[period] || 12;
  const preDays = preDaysMap[period] || 24;
  const maxDays = maxTotalDaysMap[period] || 140;

  const clampedIdx = Math.max(0, Math.min(allBars.length - 1, curDayIdx));
  const clampedSub = Math.max(1, Math.min(SUB5_PER_DAY, sub5));
  const anchorStart = sessionStartIdx !== null
    ? Math.max(0, sessionStartIdx - preDays)
    : Math.max(0, clampedIdx - preDays);
  const startDay = Math.max(anchorStart, clampedIdx - maxDays + 1);

  const out = [];
  let prevClose = startDay > 0 ? allBars[startDay - 1].close : allBars[startDay].open;

  for (let d = startDay; d <= clampedIdx; d++) {
    const dayBar = allBars[d];
    const dayPrev = d > 0 ? allBars[d - 1].close : dayBar.open;
    const day5m = getCanonical5mForDay(dayBar, d, dayPrev, seedStr, cacheMap);
    const limitSub = d === clampedIdx ? clampedSub : SUB5_PER_DAY;

    for (let k = 0; k < limitSub; k += groupSize) {
      const endK = Math.min(limitSub, k + groupSize);
      const chunk = day5m.slice(k, endK);
      if (!chunk.length) continue;

      let hi = -Infinity;
      let lo = Infinity;
      let vol = 0;
      let amt = 0;
      let turn = 0;
      for (const b of chunk) {
        if (b.high > hi) hi = b.high;
        if (b.low < lo) lo = b.low;
        vol += b.vol;
        amt += b.amount;
        turn += b.turnover || 0;
      }
      const open = chunk[0].open;
      const close = chunk[chunk.length - 1].close;
      const lastSub = chunk[chunk.length - 1];
      const pct = prevClose > 0 ? +(((close - prevClose) / prevClose) * 100).toFixed(2) : 0;

      out.push({
        date: lastSub.date,
        clock: lastSub.clock,
        dayIdx: d,
        dayStartIdx: d,
        dayEndIdx: d,
        sub5Start: chunk[0].sub5Start,
        sub5End: lastSub.sub5End,
        open,
        high: hi,
        low: lo,
        close,
        vol,
        amount: amt,
        pctChg: pct,
        turnover: +turn.toFixed(2)
      });
      prevClose = close;
    }
  }

  return out;
}

// Background auto-updater: silently refreshes stale cached & pool K-lines once per day when online
async function prewarmLatestAShareLibrary(limit = 40) {
  if (autoSyncRunning || !canTryOnline()) return getCacheStats();
  autoSyncRunning = true;
  try {
    const today = todayDateStr();
    const meta = loadSyncMeta();
    if (meta.lastSyncDate === today) {
      return getCacheStats();
    }

    const aPool = getMarketPool('a');
    const hkPool = getMarketPool('hk');
    const seen = new Set();
    const queue = [];

    // Prioritize existing local cached stocks first so the offline library stays fresh
    for (const s of [...aPool, ...hkPool]) {
      const safeKey = `${s.secid}_qfq`.replace(/[^a-zA-Z0-9._-]/g, '_');
      if (DISK_CACHED_KEYS.has(safeKey) && !seen.has(s.secid)) {
        seen.add(s.secid);
        queue.push(s);
      }
    }
    for (const s of [...aPool, ...hkPool]) {
      if (!seen.has(s.secid)) {
        seen.add(s.secid);
        queue.push(s);
      }
    }
    if (!queue.length) return getCacheStats();

    const total = queue.length;
    let cursor = Math.max(0, Number(meta.cursor) || 0) % total;
    let checked = 0;
    let updated = 0;
    const concurrency = 3;

    async function worker() {
      while (checked < total && updated < limit && canTryOnline()) {
        const stock = queue[cursor];
        cursor = (cursor + 1) % total;
        checked++;

        const safeKey = `${stock.secid}_qfq`.replace(/[^a-zA-Z0-9._-]/g, '_');
        const filePath = path.join(CACHE_DIR, `${safeKey}.json`);
        const disk = readDiskCache(filePath);
        if (disk && disk.fetchedDate === today) continue;

        try {
          const res = await getDailyHistory(stock, 'qfq', { allowOnlineRefresh: true });
          if (res && res.fetchedDate === today) {
            updated++;
          }
        } catch {
          // continue silently
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    if (updated > 0 || checked >= total) {
      writeJsonAtomic(SYNC_META_FILE, {
        lastSyncDate: today,
        cursor,
        latestDate: latestSyncedDate
      });
    }
    return getCacheStats();
  } finally {
    autoSyncRunning = false;
  }
}

module.exports = {
  DURATION_BARS,
  SUB5_PER_DAY,
  sub5ToClock,
  getWeekKey,
  getCacheStats,
  getDailyHistory,
  prewarmLatestAShareLibrary,
  createLevelData,
  classifyMarketShape,
  buildSyncedDailyBars,
  aggregateByPeriod,
  buildSyncedIntradayBars
};
