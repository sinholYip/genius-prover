'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROFILE_PATH = path.join(DATA_DIR, 'profile.json');
const ACTIVE_SESSION_PATH = path.join(DATA_DIR, 'active-session.json');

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

module.exports = {
  loadProfile,
  saveProfile,
  appendStatRecord,
  loadActiveSession,
  saveActiveSession,
  clearActiveSession
};
